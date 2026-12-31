import type {
  AttachmentMeta,
  MailAddress,
  MessageDetail,
  SendAttachment,
  UserPrefs,
} from '@jmail/shared';
import { defaultSecurity } from '../pgp/keyring';
import type { ReadMessage, Security } from '../pgp/types';
import { formatAddressFull, formatFullDate, type DateDisplayPrefs } from './format';

type ComposePrefs = UserPrefs['compose'];
export type ComposeFormat = 'html' | 'text';

/**
 * The original message quoted in a reply or forward. It is kept outside the
 * editor and added when the message is sent, so newsletters and other complex
 * HTML keep their layout instead of being flattened by the editor.
 */
export interface QuotedOriginal {
  html: string;
  text: string;
}

/** Attachments of an existing message to copy into the new one (forward, resumed draft). */
export interface SourceAttachments {
  folder: string;
  uid: number;
  parts: AttachmentMeta[];
}

export interface ComposeDraft {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  format: ComposeFormat;
  /** Editor content in HTML mode (includes the signature). */
  bodyHtml: string;
  /** Body in plain-text mode (includes the signature). */
  bodyText: string;
  quote: QuotedOriginal | null;
  /** Whether the user's text goes above or below the quote. */
  replyPosition: 'above' | 'below';
  inReplyToUid: number | null;
  inReplyToFolder: string | null;
  inReplyToMessageId: string | null;
  references: string | null;
  /** UID in the Drafts folder when editing a saved draft. */
  draftUid: number | null;
  sourceAttachments: SourceAttachments | null;
  /** Attachments already at hand, from a decrypted message. */
  localAttachments: SendAttachment[];
  /** Whether to sign and encrypt; null follows the user's default. */
  security: Security | null;
}

export const EMPTY_DRAFT: ComposeDraft = {
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  format: 'html',
  bodyHtml: '',
  bodyText: '',
  quote: null,
  replyPosition: 'above',
  inReplyToUid: null,
  inReplyToFolder: null,
  inReplyToMessageId: null,
  references: null,
  draftUid: null,
  sourceAttachments: null,
  localAttachments: [],
  security: null,
};

/** Class on the element that wraps the quoted original, so a saved draft can be split again. */
export const QUOTE_CLASS = 'jmail-quote';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Plain text as HTML paragraphs, keeping line breaks. */
export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/** The RFC 3676 "-- " separator followed by the signature, or '' if none. */
export function signatureBlock(signature: string): string {
  return signature.trim() ? `-- \n${signature.replace(/\s+$/, '')}` : '';
}

/** The signature as HTML, preferring the formatted one; '' if none. */
export function signatureHtml(compose: ComposePrefs): string {
  if (compose.signatureHtml.replace(/<[^>]*>/g, '').trim()) {
    return `<p>--&nbsp;</p>${compose.signatureHtml}`;
  }
  const text = compose.signature.replace(/\s+$/, '');
  return text.trim() ? `<p>--&nbsp;<br>${escapeHtml(text).replace(/\n/g, '<br>')}</p>` : '';
}

/** Body of a message in either format: room to type, then the signature if wanted. */
function startingBody(compose: ComposePrefs, withSignature: boolean) {
  const sigText = withSignature ? signatureBlock(compose.signature) : '';
  const sigHtml = withSignature ? signatureHtml(compose) : '';
  return {
    bodyText: sigText ? `\n\n${sigText}` : '',
    bodyHtml: `<p></p>${sigHtml ? `<p></p>${sigHtml}` : ''}`,
  };
}

/** A new, empty message, optionally addressed to `to`. */
export function newDraft(compose: ComposePrefs, to: string[] = []): ComposeDraft {
  return {
    ...EMPTY_DRAFT,
    to,
    format: compose.format,
    replyPosition: compose.replyPosition,
    ...startingBody(compose, true),
  };
}

function sameAddress(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function uniqueAddresses(list: MailAddress[], exclude: string[]): string[] {
  const out: string[] = [];
  for (const { address } of list) {
    if (!address) continue;
    if (exclude.some((e) => sameAddress(e, address))) continue;
    if (out.some((e) => sameAddress(e, address))) continue;
    out.push(address);
  }
  return out;
}

/**
 * Recipients of a reply. Reply goes to Reply-To (else From). Reply all also
 * copies everyone else on To and Cc, leaving out yourself. Replying to your own
 * message (from Sent) goes back to its original recipients.
 */
export function replyRecipients(
  m: MessageDetail,
  self: string,
  all: boolean,
): { to: string[]; cc: string[] } {
  const fromSelf = m.from.some((a) => sameAddress(a.address, self));
  if (fromSelf) {
    return { to: uniqueAddresses(m.to, []), cc: all ? uniqueAddresses(m.cc, []) : [] };
  }
  const base = m.replyTo.length ? m.replyTo : m.from;
  const to = uniqueAddresses(base, []);
  if (!all) return { to, cc: [] };
  return { to, cc: uniqueAddresses([...m.to, ...m.cc], [self, ...to]) };
}

function prefixed(subject: string, prefix: 'Re' | 'Fwd'): string {
  const pattern = prefix === 'Re' ? /^re:/i : /^(fwd?|fw):/i;
  return pattern.test(subject.trim()) ? subject : `${prefix}: ${subject}`;
}

/** Removes <style> blocks: in a reply they would restyle the reply itself. */
function withoutStyles(html: string): string {
  return html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
}

function originalHtml(m: MessageDetail): string {
  return m.html ?? textToHtml(m.text ?? '');
}

/** "On <date>, <sender> wrote:" with the original quoted, in both formats. */
export function replyQuote(m: MessageDetail, dates: DateDisplayPrefs): QuotedOriginal {
  const intro = `On ${formatFullDate(m.date, dates)}, ${m.from.map(formatAddressFull).join(', ')} wrote:`;
  const quotedText = (m.text ?? '')
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');
  return {
    text: `${intro}\n${quotedText}`,
    html:
      `<p>${escapeHtml(intro)}</p>` +
      `<blockquote type="cite" style="margin:0 0 0 0.8ex;border-left:1px solid #ccc;padding-left:1ex">` +
      `${withoutStyles(originalHtml(m))}</blockquote>`,
  };
}

/** The "Forwarded message" header block followed by the original, in both formats. */
export function forwardQuote(m: MessageDetail, dates: DateDisplayPrefs): QuotedOriginal {
  const rows: [string, string][] = [
    ['From', m.from.map(formatAddressFull).join(', ')],
    ['Date', formatFullDate(m.date, dates)],
    ['Subject', m.subject],
    ['To', m.to.map(formatAddressFull).join(', ')],
  ];
  if (m.cc.length) rows.push(['Cc', m.cc.map(formatAddressFull).join(', ')]);
  const title = '---------- Forwarded message ----------';
  return {
    text: `${title}\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${m.text ?? ''}`,
    html:
      `<p>${title}<br>${rows.map(([k, v]) => `${k}: ${escapeHtml(v)}`).join('<br>')}</p>` +
      originalHtml(m),
  };
}

/** Attachments worth copying: inline images already live in the HTML as data: URLs. */
export function copyableAttachments(m: MessageDetail): AttachmentMeta[] {
  return m.attachments.filter((a) => !(a.inline && a.contentId));
}

/** Answers to an encrypted message are encrypted too: they quote it. */
export function securityFor(m: ReadMessage, prefs: UserPrefs): Security | null {
  if (!m.opened?.encrypted && m.pgp !== 'encrypted') return null;
  return { ...defaultSecurity(prefs.pgp.defaultMode), encrypt: true };
}

export function replyDraft(
  m: ReadMessage,
  prefs: UserPrefs,
  self: string,
  all: boolean,
): ComposeDraft {
  return {
    ...EMPTY_DRAFT,
    ...replyRecipients(m, self, all),
    subject: prefixed(m.subject, 'Re'),
    format: prefs.compose.format,
    replyPosition: prefs.compose.replyPosition,
    ...startingBody(prefs.compose, prefs.compose.signatureOnReply),
    quote: replyQuote(m, prefs.appearance),
    inReplyToUid: m.uid,
    inReplyToFolder: m.folder,
    security: securityFor(m, prefs),
  };
}

export function forwardDraft(m: ReadMessage, prefs: UserPrefs): ComposeDraft {
  const parts = copyableAttachments(m);
  return {
    ...EMPTY_DRAFT,
    subject: prefixed(m.subject, 'Fwd'),
    format: prefs.compose.format,
    // A forward always reads top-down: your note, then the forwarded message.
    replyPosition: 'above',
    ...startingBody(prefs.compose, prefs.compose.signatureOnReply),
    quote: forwardQuote(m, prefs.appearance),
    sourceAttachments: parts.length ? { folder: m.folder, uid: m.uid, parts } : null,
    localAttachments: m.opened?.attachments ?? [],
    security: securityFor(m, prefs),
  };
}

/** The HTML that is sent: the user's text and the quote, in the chosen order. */
export function assembleHtml(draft: Pick<ComposeDraft, 'bodyHtml' | 'quote' | 'replyPosition'>) {
  if (!draft.quote) return draft.bodyHtml;
  const quote = `<div class="${QUOTE_CLASS}">${draft.quote.html}</div>`;
  return draft.replyPosition === 'below'
    ? `${quote}${draft.bodyHtml}`
    : `${draft.bodyHtml}${quote}`;
}

/** The plain text that is sent: the user's text and the quote, in the chosen order. */
export function assembleText(draft: Pick<ComposeDraft, 'bodyText' | 'quote' | 'replyPosition'>) {
  const body = draft.bodyText.replace(/\s+$/, '');
  if (!draft.quote) return body;
  return draft.replyPosition === 'below'
    ? `${draft.quote.text}\n\n${body}`
    : `${body}\n\n${draft.quote.text}`;
}

const ADDRESS = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

/** "Jo <jo@x.com>" → "jo@x.com"; trims and strips mailto:. */
export function normalizeRecipient(value: string): string {
  const angle = value.match(/<([^>]+)>/);
  return (angle ? angle[1]! : value).trim().replace(/^mailto:/i, '');
}

export function isValidAddress(value: string): boolean {
  return ADDRESS.test(value);
}

// Words that usually mean "there's a file with this message".
const ATTACHMENT_WORDS =
  /\b(attach(ed|ment|ments|ing)?|enclosed|i've included|see the file|pdf attached)\b/i;

/** True when the user's own text mentions an attachment (the quote is not checked). */
export function mentionsAttachment(text: string): boolean {
  // Ignore the signature: a "see attached" in it shouldn't nag on every message.
  const ownText = text.split(/^-- ?$/m)[0] ?? text;
  return ATTACHMENT_WORDS.test(ownText);
}
