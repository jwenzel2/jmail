import type { ServerResponse } from 'node:http';
import {
  MAX_SEND_ATTACHMENTS_BYTES,
  messageActionSchema,
  messageListFilterSchema,
  messageListSortSchema,
  saveDraftSchema,
  sendMessageSchema,
} from '@jmail/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../plugins/guards.js';
import { listFolders } from '../mail/folders.js';
import {
  getConversation,
  isGroupable,
  listConversations,
  listConversationUids,
} from '../mail/conversations.js';
import { watchInbox } from '../mail/imapPool.js';
import {
  applyAction,
  downloadMessageSource,
  emptyFolderByRole,
  getMessage,
  invalidateFolderCache,
  listMessages,
  listMessageUids,
  searchMessages,
  searchMessagesGrouped,
  SEARCH_GROUPS,
  SEARCH_PAGE_SIZE,
  streamAttachment,
} from '../mail/messages.js';
import { pipeline } from 'node:stream/promises';
import { deleteDraft, NoDraftsFolderError, saveDraft, sendMessage } from '../mail/smtp.js';
import { listContacts } from '../repositories/contacts.js';

// '1' groups messages into conversations. Off unless asked for, so clients that
// expect one row per message (the Android app) keep getting that.
const threadsParam = z.enum(['0', '1']).default('0');

const listQuerySchema = z.object({
  threads: threadsParam,
  folder: z.string().default('INBOX'),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).default(50),
  filter: messageListFilterSchema.default('all'),
  sort: messageListSortSchema.default('dateDesc'),
  /**
   * '1' skips the cached listing. Clients without the new-mail event stream
   * (the Android app) send it on an explicit refresh, so mail that arrived
   * within the cache lifetime shows up.
   */
  refresh: z.literal('1').optional(),
});

const emptyFolderSchema = z.object({ role: z.enum(['trash', 'junk']) });

const messageParamsSchema = z.object({
  folder: z.string().min(1),
  uid: z.coerce.number().int().positive(),
});

const searchQuerySchema = z.object({
  threads: threadsParam,
  folder: z.string().default('INBOX'),
  q: z.string().min(1),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).default(50),
  filter: messageListFilterSchema.default('all'),
  sort: messageListSortSchema.default('dateDesc'),
});

const groupedSearchQuerySchema = z
  .object({
    folder: z.string().default('INBOX'),
    q: z.string().trim().min(1).max(200),
    // Comma-separated subset of subject,body,to,from; all of them by default.
    fields: z
      .string()
      .optional()
      .transform((v) => (v ? v.split(',').map((f) => f.trim()) : [...SEARCH_GROUPS]))
      .pipe(z.array(z.enum(SEARCH_GROUPS)).min(1)),
    // Whether to include matching address-book contacts.
    contacts: z.enum(['0', '1']).default('1'),
    // Matches per field.
    limit: z.coerce.number().int().positive().max(100).default(SEARCH_PAGE_SIZE),
    // Continues one field from the `next` value of its previous page.
    cursor: z
      .string()
      .regex(/^\d{1,10}(\.\d{1,10})?$/)
      .optional(),
  })
  .refine((query) => !query.cursor || query.fields.length === 1, {
    path: ['cursor'],
    message: 'cursor needs exactly one field',
  });

const conversationQuerySchema = z.object({
  folder: z.string().min(1),
  uid: z.coerce.number().int().positive(),
});

const uidsQuerySchema = z.object({
  threads: threadsParam,
  folder: z.string().default('INBOX'),
  q: z.string().optional().default(''),
  filter: messageListFilterSchema.default('all'),
});

const attachmentParamsSchema = messageParamsSchema.extend({
  partId: z.string().min(1),
});

const draftParamsSchema = z.object({ uid: z.coerce.number().int().positive() });

const SEND_BODY_LIMIT_BYTES = Math.ceil(MAX_SEND_ATTACHMENTS_BYTES * 2);

function smtpMessage(err: unknown): string {
  const error = err as { response?: unknown; message?: unknown };
  if (typeof error.response === 'string' && error.response.trim()) return error.response;
  if (typeof error.message === 'string' && error.message.trim()) return error.message;
  return 'Failed to send message.';
}

function isMessageSizeError(err: unknown): boolean {
  const error = err as {
    responseCode?: unknown;
    code?: unknown;
    response?: unknown;
    message?: unknown;
  };
  const text = [error.code, error.response, error.message].filter(Boolean).join(' ');
  return error.responseCode === 552 || /size|too large|exceed/i.test(text);
}

/** Narrows req.currentUser/sessionId after requireAuth; returns the pair or replies 401. */
function authed(req: FastifyRequest): { sid: string; email: string } {
  // requireAuth guarantees currentUser; sessionId is set alongside it.
  const user = req.currentUser;
  const sid = req.sessionId;
  if (!user || !sid) throw new Error('unauthenticated');
  return { sid, email: user.email };
}

export async function mailRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAuth);

  app.get('/api/mail/folders', async (req) => {
    const { sid, email } = authed(req);
    return listFolders(sid, email);
  });

  app.get('/api/mail/messages', async (req) => {
    const { sid, email } = authed(req);
    const { folder, page, pageSize, filter, sort, refresh, threads } = listQuerySchema.parse(
      req.query,
    );
    if (refresh) invalidateFolderCache(sid, email);
    if (threads === '1' && isGroupable(sort)) {
      return listConversations(sid, email, folder, page, pageSize, filter, sort);
    }
    return listMessages(sid, email, folder, page, pageSize, filter, sort);
  });

  app.get('/api/mail/search', async (req) => {
    const { sid, email } = authed(req);
    const { folder, q, page, pageSize, filter, sort, threads } = searchQuerySchema.parse(req.query);
    if (threads === '1' && isGroupable(sort)) {
      return listConversations(sid, email, folder, page, pageSize, filter, sort, q);
    }
    return searchMessages(sid, email, folder, q, page, pageSize, filter, sort);
  });

  // Grouped search: subject, body, to and from matches in this folder, plus the
  // address-book contacts that match. `next` holds each field's cursor for
  // loading more (null when there are no more matches).
  app.get('/api/mail/search/grouped', async (req) => {
    const { sid, email } = authed(req);
    const query = groupedSearchQuerySchema.parse(req.query);
    const { folder, q, fields, limit, cursor } = query;
    const [groups, contacts] = await Promise.all([
      searchMessagesGrouped(sid, email, folder, q, fields, { limit, cursor }),
      query.contacts === '1' ? listContacts(req.currentUser!.id, q) : Promise.resolve([]),
    ]);
    const pages = Object.entries(groups);
    return {
      folder,
      query: q,
      ...Object.fromEntries(pages.map(([group, page]) => [group, page.messages])),
      next: Object.fromEntries(pages.map(([group, page]) => [group, page.next])),
      contacts,
    };
  });

  app.get('/api/mail/message-uids', async (req) => {
    const { sid, email } = authed(req);
    const { folder, q, filter, threads } = uidsQuerySchema.parse(req.query);
    const list = threads === '1' ? listConversationUids : listMessageUids;
    return { uids: await list(sid, email, folder, filter, q) };
  });

  // Every message of the conversation that the given message belongs to.
  app.get('/api/mail/conversation', async (req, reply) => {
    const { sid, email } = authed(req);
    const { folder, uid } = conversationQuerySchema.parse(req.query);
    const conversation = await getConversation(sid, email, folder, uid);
    if (!conversation) return reply.code(404).send({ error: 'not_found' });
    return conversation;
  });

  app.get('/api/mail/message/:folder/:uid', async (req, reply) => {
    const { sid, email } = authed(req);
    const { folder, uid } = messageParamsSchema.parse(req.params);
    const peek = (req.query as { peek?: string } | undefined)?.peek === '1';
    const message = await getMessage(sid, email, decodeURIComponent(folder), uid, { peek });
    if (!message) return reply.code(404).send({ error: 'not_found' });
    return message;
  });

  app.get('/api/mail/message/:folder/:uid/source.eml', async (req, reply) => {
    const { sid, email } = authed(req);
    const { folder, uid } = messageParamsSchema.parse(req.params);
    const source = await downloadMessageSource(sid, email, decodeURIComponent(folder), uid);
    if (!source) return reply.code(404).send({ error: 'not_found' });
    return reply
      .header('content-type', 'message/rfc822')
      .header('content-disposition', `attachment; filename="message-${uid}.eml"`)
      .send(source);
  });

  app.get('/api/mail/message/:folder/:uid/attachment/:partId', async (req, reply: FastifyReply) => {
    const { sid, email } = authed(req);
    const { folder, uid, partId } = attachmentParamsSchema.parse(req.params);

    // Stream the part straight to the client so large attachments never sit
    // fully buffered in the API's heap. The IMAP lock is held for the duration
    // of the pipe, so we drive the response via reply.raw and await completion.
    const found = await streamAttachment(
      sid,
      email,
      decodeURIComponent(folder),
      uid,
      partId,
      async (meta, content) => {
        reply.hijack();
        const headers: Record<string, string> = {
          'content-type': meta.contentType,
        };
        if (meta.filename) {
          headers['content-disposition'] =
            `attachment; filename="${meta.filename.replace(/"/g, '')}"`;
        }
        reply.raw.writeHead(200, headers);
        await pipeline(content, reply.raw);
      },
    );

    if (!found && !reply.raw.headersSent) {
      return reply.code(404).send({ error: 'not_found' });
    }
  });

  app.post('/api/mail/actions', async (req) => {
    const { sid, email } = authed(req);
    const action = messageActionSchema.parse(req.body);
    // markSpam / notSpam return Rspamd learn counts; other actions return null.
    return (await applyAction(sid, email, action)) ?? { ok: true };
  });

  app.post('/api/mail/folders/empty', async (req, reply) => {
    const { sid, email } = authed(req);
    const { role } = emptyFolderSchema.parse(req.body);
    const removed = await emptyFolderByRole(sid, email, role);
    if (removed === null) return reply.code(404).send({ error: 'folder_not_found' });
    return { ok: true, removed };
  });

  app.post('/api/mail/send', { bodyLimit: SEND_BODY_LIMIT_BYTES }, async (req, reply) => {
    const { sid } = authed(req);
    const user = req.currentUser as NonNullable<typeof req.currentUser>;
    const parsed = sendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return reply.code(400).send({
        error: 'invalid_message',
        message: issue?.message ?? 'Message payload is invalid.',
      });
    }

    try {
      return await sendMessage(sid, user, parsed.data);
    } catch (err) {
      req.log.error({ err }, 'failed to send message');
      if (isMessageSizeError(err)) {
        return reply.code(413).send({
          error: 'message_too_large',
          message: 'The mail server rejected the message as too large. Try a smaller image.',
        });
      }
      return reply.code(502).send({
        error: 'smtp_send_failed',
        message: smtpMessage(err),
      });
    }
  });

  // Saves (or replaces) a draft in the Drafts folder.
  app.post('/api/mail/drafts', { bodyLimit: SEND_BODY_LIMIT_BYTES }, async (req, reply) => {
    const { sid } = authed(req);
    const user = req.currentUser as NonNullable<typeof req.currentUser>;
    const parsed = saveDraftSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'invalid_draft',
        message: parsed.error.issues[0]?.message ?? 'Draft payload is invalid.',
      });
    }
    try {
      return await saveDraft(sid, user, parsed.data);
    } catch (err) {
      if (err instanceof NoDraftsFolderError) {
        return reply.code(409).send({
          error: 'no_drafts_folder',
          message: 'This mailbox has no Drafts folder, so drafts cannot be saved.',
        });
      }
      req.log.error({ err }, 'failed to save draft');
      return reply.code(502).send({ error: 'draft_save_failed', message: 'Failed to save draft.' });
    }
  });

  app.delete('/api/mail/drafts/:uid', async (req) => {
    const { sid } = authed(req);
    const { uid } = draftParamsSchema.parse(req.params);
    await deleteDraft(sid, req.currentUser as NonNullable<typeof req.currentUser>, uid);
    return { ok: true };
  });

  // Event streams stay open as long as a tab does, and closing the server waits
  // for every connection. End them first, or a restart hangs until systemd
  // kills the process. Browsers reconnect by themselves.
  const eventStreams = new Set<ServerResponse>();
  app.addHook('preClose', async () => {
    for (const stream of eventStreams) stream.destroy();
  });

  // Server-Sent Events stream for real-time new-mail notifications.
  // Starts a dedicated IMAP IDLE connection and pushes a 'mail' event
  // whenever the server reports new messages in INBOX.
  app.get('/api/mail/events', async (req, reply) => {
    const { sid, email } = authed(req);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    eventStreams.add(res);

    const send = (payload: object) => {
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        /* client gone */
      }
    };

    // If the stream drops (proxy timeout, API restart), reconnect after 5 s.
    res.write('retry: 5000\n\n');
    send({ type: 'connected' });

    const stopIdle = watchInbox(sid, email, (added) => {
      // Bust the server-side cache so the next client fetch sees fresh data.
      invalidateFolderCache(sid, email);
      send({ type: 'mail', folder: 'INBOX', newCount: added });
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        /* client gone */
      }
    }, 25_000);

    await new Promise<void>((resolve) => {
      req.raw.on('close', resolve);
    });

    eventStreams.delete(res);
    clearInterval(heartbeat);
    stopIdle();
    res.end();
  });
}
