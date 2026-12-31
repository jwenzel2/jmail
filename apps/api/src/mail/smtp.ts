import { randomBytes } from 'node:crypto';
import type { CurrentUser, SaveDraft, SaveDraftResponse, SendMessage } from '@jmail/shared';
import nodemailer from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer/index.js';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { config } from '../config.js';
import { getPrefs } from '../repositories/prefs.js';
import { getValidAccessToken } from '../services/tokens.js';
import { extractDataImages, headerFromBlock, htmlToPlainText, replyThreading } from './compose.js';
import { expireConversationFolders } from './conversations.js';
import { getFolderByRole } from './folders.js';
import { invalidateFolderCache } from './messages.js';
import { openMailbox, withImap } from './imapPool.js';
import { pgpMessage } from './pgpMime.js';

function buildRaw(options: Mail.Options): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    new MailComposer(options).compile().build((err, message) => {
      if (err) reject(err);
      else resolve(message);
    });
  });
}

/** The raw message; a body the client signed or encrypted is used as is. */
async function buildMessage(
  options: Mail.Options,
  { pgp }: Pick<SendMessage | SaveDraft, 'pgp'>,
): Promise<Buffer> {
  if (!pgp) return buildRaw(options);
  const headers = await buildRaw({ ...options, text: ' ', html: undefined, attachments: [] });
  return pgpMessage(headers, pgp);
}

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1) || 'jmail.local';
}

/**
 * In-Reply-To / References for a reply. From the original message when it is
 * still addressed by UID, else from headers a resumed draft carried over.
 */
async function threadingHeaders(
  sid: string,
  user: CurrentUser,
  msg: SendMessage | SaveDraft,
): Promise<{ inReplyTo?: string; references?: string }> {
  if (msg.inReplyToUid && msg.inReplyToFolder) {
    try {
      const orig = await withImap(sid, user.email, async (client) => {
        const lock = await openMailbox(client, msg.inReplyToFolder as string);
        try {
          return await client.fetchOne(
            `${msg.inReplyToUid}`,
            { uid: true, envelope: true, headers: ['references'] },
            { uid: true },
          );
        } finally {
          lock.release();
        }
      });
      const messageId = orig ? orig.envelope?.messageId : undefined;
      if (orig && messageId) {
        const parentRefs = orig.headers
          ? headerFromBlock(orig.headers.toString('utf8'), 'references')
          : undefined;
        return replyThreading(messageId, parentRefs);
      }
    } catch {
      /* threading headers are best-effort */
    }
  }
  if (msg.inReplyToMessageId) {
    return {
      inReplyTo: msg.inReplyToMessageId,
      references: msg.references ?? msg.inReplyToMessageId,
    };
  }
  return {};
}

/** Nodemailer options shared by sending and saving a draft. */
async function composeOptions(
  sid: string,
  user: CurrentUser,
  msg: SendMessage | SaveDraft,
): Promise<Mail.Options> {
  // Display name: the user's own setting, else the name from the identity
  // provider. Nodemailer encodes and quotes it, so any characters are safe.
  const prefs = await getPrefs(user.id).catch(() => null);
  const fromName = prefs?.compose.displayName || user.displayName || '';
  const domain = domainOf(user.email);

  let html: string | undefined;
  const inline: Mail.Attachment[] = [];
  if (msg.html) {
    const extracted = extractDataImages(msg.html, domain);
    html = extracted.html;
    for (const image of extracted.images) {
      inline.push({
        filename: image.filename,
        content: image.content,
        contentType: image.contentType,
        cid: image.cid,
        contentDisposition: 'inline',
      });
    }
  }
  // With HTML and no explicit plain text, derive the text alternative so
  // plain-text readers (and spam filters) get a matching part.
  const text = msg.text || (msg.html ? htmlToPlainText(msg.html) : '');

  return {
    from: fromName ? { name: fromName, address: user.email } : user.email,
    to: msg.to,
    cc: msg.cc,
    bcc: msg.bcc,
    subject: msg.subject,
    text: text || undefined,
    html,
    attachments: [
      ...msg.attachments.map((attachment) => ({
        filename: attachment.filename,
        content: Buffer.from(attachment.contentBase64, 'base64'),
        contentType: attachment.contentType,
      })),
      ...inline,
    ],
    messageId: `<${randomBytes(16).toString('hex')}@${domain}>`,
    ...(await threadingHeaders(sid, user, msg)),
  };
}

/** Deletes one message from Drafts permanently (no copy to Trash). */
async function removeDraft(sid: string, email: string, uid: number): Promise<void> {
  const drafts = await getFolderByRole(sid, email, 'drafts');
  if (!drafts) return;
  await withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, drafts);
    try {
      await client.messageDelete(`${uid}`, { uid: true });
    } finally {
      lock.release();
    }
  });
}

/** Sends a message over SMTP submission (XOAUTH2) and appends it to Sent. */
export async function sendMessage(
  sid: string,
  user: CurrentUser,
  msg: SendMessage,
): Promise<{ messageId: string | undefined }> {
  if (!config.SMTP_HOST) throw new Error('smtp_not_configured');
  const token = await getValidAccessToken(sid);
  if (!token) throw new Error('no_access_token');

  const raw = await buildMessage(await composeOptions(sid, user, msg), msg);

  const transporter = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth: { type: 'OAuth2', user: user.email, accessToken: token },
    tls: { rejectUnauthorized: config.SMTP_TLS_REJECT_UNAUTHORIZED },
  });

  const recipients = [...msg.to, ...msg.cc, ...msg.bcc];
  const info = await transporter.sendMail({
    envelope: { from: user.email, to: recipients },
    raw,
  });

  // Best-effort copy to the Sent folder.
  try {
    const sent = await getFolderByRole(sid, user.email, 'sent');
    if (sent) {
      await withImap(sid, user.email, (client) => client.append(sent, raw, ['\\Seen']));
    }
  } catch {
    /* ignore */
  }

  // Mark the original as answered, as other clients do. Best-effort.
  if (msg.inReplyToUid && msg.inReplyToFolder) {
    try {
      await withImap(sid, user.email, async (client) => {
        const lock = await openMailbox(client, msg.inReplyToFolder as string);
        try {
          await client.messageFlagsAdd(`${msg.inReplyToUid}`, ['\\Answered'], { uid: true });
        } finally {
          lock.release();
        }
      });
    } catch {
      /* ignore */
    }
  }

  // The message is out; the draft it came from is no longer needed.
  if (msg.draftUid) {
    try {
      await removeDraft(sid, user.email, msg.draftUid);
    } catch {
      /* ignore */
    }
  }

  invalidateFolderCache(sid, user.email);
  // So the conversation shows the new message right away.
  expireConversationFolders(user.email);
  return { messageId: info.messageId };
}

/** Thrown when the account has no folder with the \Drafts special-use flag. */
export class NoDraftsFolderError extends Error {
  constructor() {
    super('no_drafts_folder');
  }
}

/**
 * Saves a draft to the Drafts folder, replacing `draft.draftUid` if given.
 * The new copy is stored before the old one is removed, so a failure never
 * loses the user's work.
 */
export async function saveDraft(
  sid: string,
  user: CurrentUser,
  draft: SaveDraft,
): Promise<SaveDraftResponse> {
  const drafts = await getFolderByRole(sid, user.email, 'drafts');
  if (!drafts) throw new NoDraftsFolderError();

  const options = await composeOptions(sid, user, draft);
  // Lets the client reopen a plain-text draft as plain text. Drafts only: the
  // header never goes out with a sent message.
  // An encrypted draft tells once it is decrypted.
  if (!draft.pgp) options.headers = { 'X-Jmail-Draft-Format': draft.html ? 'html' : 'text' };
  const raw = await buildMessage(options, draft);
  const messageId = options.messageId as string;

  const uid = await withImap(sid, user.email, async (client) => {
    const appended = await client.append(drafts, raw, ['\\Draft', '\\Seen']);
    if (appended && appended.uid) return appended.uid;
    // No UIDPLUS: find the copy we just stored by its Message-ID.
    const lock = await openMailbox(client, drafts);
    try {
      const found = await client.search({ header: { 'message-id': messageId } }, { uid: true });
      return found && found.length ? Math.max(...found) : null;
    } finally {
      lock.release();
    }
  });

  if (draft.draftUid && draft.draftUid !== uid) {
    try {
      await removeDraft(sid, user.email, draft.draftUid);
    } catch {
      /* a stale copy is better than a failed save */
    }
  }

  invalidateFolderCache(sid, user.email);
  return { folder: drafts, uid };
}

/** Discards a draft. */
export async function deleteDraft(sid: string, user: CurrentUser, uid: number): Promise<void> {
  await removeDraft(sid, user.email, uid);
  invalidateFolderCache(sid, user.email);
}
