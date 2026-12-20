import { randomBytes } from 'node:crypto';
import { convert } from 'html-to-text';

export interface InlineImage {
  cid: string;
  filename: string;
  contentType: string;
  content: Buffer;
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
};

// One <img> tag's src="data:<type>;base64,<data>". The tag scan is bounded so a
// long run of attributes can't make the match quadratic.
const DATA_IMAGE =
  /(<img\b[^<>]{0,2048}?\bsrc\s*=\s*)(["'])data:([a-z0-9.+-]{1,100}\/[a-z0-9.+-]{1,100});base64,([a-z0-9+/=\s]+)\2/gi;

/**
 * Moves base64 `data:` images out of the HTML into inline attachments
 * referenced by `cid:`. Mail clients (Gmail, Outlook) block `data:` images, but
 * show `cid:` ones. The editor stores pasted images as `data:` URLs, and the
 * reader turns a message's inline parts into `data:` URLs too, so quoting or
 * resuming a message goes through here as well.
 */
export function extractDataImages(
  html: string,
  domain = 'jmail.local',
): { html: string; images: InlineImage[] } {
  const images: InlineImage[] = [];
  const out = html.replace(
    DATA_IMAGE,
    (_match, prefix: string, quote: string, type: string, data: string) => {
      const contentType = type.toLowerCase();
      const cid = `${randomBytes(10).toString('hex')}@${domain}`;
      images.push({
        cid,
        filename: `image-${images.length + 1}.${EXTENSIONS[contentType] ?? 'bin'}`,
        contentType,
        content: Buffer.from(data.replace(/\s+/g, ''), 'base64'),
      });
      return `${prefix}${quote}cid:${cid}${quote}`;
    },
  );
  return { html: out, images };
}

/** Plain-text alternative for an HTML body: quotes as "> ", lists as "* ", images dropped. */
export function htmlToPlainText(html: string): string {
  return convert(html, {
    wordwrap: 76,
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { hideLinkHrefIfSameAsText: true, ignoreHref: false } },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'h3', options: { uppercase: false } },
      { selector: 'table', format: 'dataTable' },
    ],
  }).trim();
}

/** Value of one header in a raw header block, unfolded; undefined if absent. */
export function headerFromBlock(block: string, name: string): string | undefined {
  const target = `${name.toLowerCase()}:`;
  let value: string | undefined;
  for (const line of block.split(/\r?\n/)) {
    if (value !== undefined) {
      if (/^\s/.test(line)) {
        value += ` ${line.trim()}`;
        continue;
      }
      break;
    }
    if (line.toLowerCase().startsWith(target)) value = line.slice(target.length).trim();
  }
  return value;
}

/**
 * In-Reply-To and References for a reply to a message with `messageId`, whose
 * own References header was `parentReferences`: the parent's chain followed by
 * the parent itself (RFC 5322 §3.6.4).
 */
export function replyThreading(
  messageId: string,
  parentReferences?: string,
): { inReplyTo: string; references: string } {
  const chain = (parentReferences ?? '').split(/\s+/).filter(Boolean);
  if (!chain.includes(messageId)) chain.push(messageId);
  return { inReplyTo: messageId, references: chain.join(' ') };
}
