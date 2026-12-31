import type { MessageDetail, UserPrefs } from '@jmail/shared';
import type { ReadMessage } from '../pgp/types';
import { attachmentUrl } from '../api/mail';
import {
  copyableAttachments,
  EMPTY_DRAFT,
  QUOTE_CLASS,
  securityFor,
  type ComposeDraft,
  type QuotedOriginal,
} from './compose';

// Browser-only compose helpers (they need the DOM, FileReader or fetch).

const BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE']);

/** Readable plain text from HTML: paragraphs, line breaks, "* " lists and "> " quotes. */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('style, script').forEach((el) => el.remove());

  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/g, ' ');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const inner = () => Array.from(el.childNodes).map(walk).join('');
    switch (el.tagName) {
      case 'BR':
        return '\n';
      case 'IMG':
        return '';
      case 'HR':
        return '\n\n----------\n\n';
      case 'PRE':
        // The only element whose spaces and line breaks count.
        return `\n\n${el.textContent ?? ''}\n\n`;
      case 'TR':
        return `\n${inner().trim()}`;
      case 'LI':
        return `\n* ${inner().trim()}`;
      case 'A': {
        const text = inner();
        const href = el.getAttribute('href') ?? '';
        return href && !href.startsWith('mailto:') && href !== text.trim()
          ? `${text} [${href}]`
          : text;
      }
      case 'BLOCKQUOTE': {
        const quoted = inner()
          .trim()
          .replace(/\n{3,}/g, '\n\n');
        return `\n\n${quoted
          .split('\n')
          .map((l) => (l ? `> ${l}` : '>'))
          .join('\n')}\n\n`;
      }
      case 'TD':
      case 'TH':
        return `${inner().trim()}  `;
      default:
        return BLOCKS.has(el.tagName) ? `\n\n${inner().trim()}\n\n` : inner();
    }
  };

  return (
    walk(doc.body)
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      // Keep the RFC 3676 signature separator's trailing space ("-- ").
      .replace(/^--$/m, '-- ')
      .trim()
  );
}

/** True when the HTML has nothing visible: no text, images, tables or lines. */
export function isBlankHtml(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return !doc.body.textContent?.trim() && !doc.body.querySelector('img, table, hr');
}

/** Whether a saved draft was written in plain-text mode (header set by the server). */
function draftFormat(m: MessageDetail): 'html' | 'text' {
  const match = m.rawHeaders.match(/^x-jmail-draft-format:\s*(\w+)/im);
  if (match) return match[1]!.toLowerCase() === 'text' ? 'text' : 'html';
  // Drafts from other clients: HTML if they had any.
  return /^content-type:\s*text\/plain/im.test(m.rawHeaders) ? 'text' : 'html';
}

/**
 * Turns a message from the Drafts folder back into an editable draft, splitting
 * our quote wrapper off so it is shown, and sent, unchanged.
 */
export function draftFromMessage(m: ReadMessage, prefs: UserPrefs): ComposeDraft {
  const format = m.opened ? (m.html ? 'html' : 'text') : draftFormat(m);
  let bodyHtml = m.html ?? '';
  let quote: QuotedOriginal | null = null;
  let replyPosition: 'above' | 'below' = prefs.compose.replyPosition;

  if (format === 'html' && m.html) {
    const doc = new DOMParser().parseFromString(m.html, 'text/html');
    const wrapper = doc.body.querySelector(`.${QUOTE_CLASS}`);
    if (wrapper) {
      // The quote is "above" the user's text when nothing visible precedes it.
      let before = '';
      for (let n = wrapper.previousSibling; n; n = n.previousSibling) before += n.textContent ?? '';
      replyPosition = before.trim() ? 'above' : 'below';
      quote = { html: wrapper.innerHTML, text: htmlToText(wrapper.innerHTML) };
      wrapper.remove();
      bodyHtml = doc.body.innerHTML;
    }
  }

  const parts = copyableAttachments(m);
  return {
    ...EMPTY_DRAFT,
    to: m.to.map((a) => a.address),
    cc: m.cc.map((a) => a.address),
    bcc: m.bcc.map((a) => a.address),
    subject: m.subject,
    format,
    bodyHtml: format === 'html' ? bodyHtml : '',
    bodyText: format === 'text' ? (m.text ?? '') : '',
    quote,
    replyPosition,
    inReplyToMessageId: m.inReplyTo ?? null,
    references: m.references ?? null,
    draftUid: m.uid,
    sourceAttachments: parts.length ? { folder: m.folder, uid: m.uid, parts } : null,
    localAttachments: m.opened?.attachments ?? [],
    security: securityFor(m, prefs),
  };
}

/** A file as a data: URL. */
export function readFileDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

/** A file's contents as base64 (no data: prefix). */
export async function readFileBase64(file: Blob): Promise<string> {
  const url = await readFileDataUrl(file);
  return url.slice(url.indexOf(',') + 1);
}

/** Downloads an attachment of an existing message, as base64. */
export async function fetchAttachmentBase64(
  folder: string,
  uid: number,
  partId: string,
): Promise<string> {
  const res = await fetch(attachmentUrl(folder, uid, partId), { credentials: 'include' });
  if (!res.ok) throw new Error(`Attachment download failed: ${res.status}`);
  return readFileBase64(await res.blob());
}
