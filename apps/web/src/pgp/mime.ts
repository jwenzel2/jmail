import type { SendAttachment } from '@jmail/shared';

// Just enough MIME for PGP/MIME: building the part that gets signed or
// encrypted, and finding the parts of a received message. Raw messages are
// handled as "binary strings", one character per byte, so that signed bytes
// are never changed by decoding them.

const CRLF = '\r\n';

export function bytesToBinary(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return out;
}

export function binaryToBytes(binary: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  return btoa(bytesToBinary(bytes));
}

// ---- Building --------------------------------------------------------------

/** Quoted-printable: ASCII lines of at most 76 characters with no trailing spaces. */
export function quotedPrintable(text: string): string {
  const encodeByte = (byte: number) => `=${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  const encoder = new TextEncoder();
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      let out = '';
      let length = 0;
      const last = line.length - 1;
      let index = 0;
      for (const char of line) {
        const plain =
          (char >= '!' && char <= '~' && char !== '=') ||
          ((char === ' ' || char === '\t') && index !== last);
        // "From " and "." at the start of a line get rewritten by some servers.
        const risky = length === 0 && (char === '.' || char === 'F');
        const piece =
          plain && !risky ? char : Array.from(encoder.encode(char), encodeByte).join('');
        if (length + piece.length > 75) {
          out += `=${CRLF}`;
          length = 0;
        }
        out += piece;
        length += piece.length;
        index += char.length;
      }
      return out;
    })
    .join(CRLF);
}

function base64Lines(base64: string): string {
  return (base64.replace(/\s+/g, '').match(/.{1,76}/g) ?? []).join(CRLF);
}

function boundary(): string {
  return `----jmail-${crypto.randomUUID()}`;
}

function multipart(type: string, parts: string[]): string {
  const mark = boundary();
  return [
    `Content-Type: multipart/${type}; boundary="${mark}"`,
    '',
    ...parts.flatMap((part) => [`--${mark}`, part]),
    `--${mark}--`,
    '',
  ].join(CRLF);
}

function textPart(subtype: 'plain' | 'html', text: string): string {
  return [
    `Content-Type: text/${subtype}; charset=utf-8`,
    'Content-Transfer-Encoding: quoted-printable',
    '',
    quotedPrintable(text),
  ].join(CRLF);
}

function safeType(contentType: string): string {
  return /^[\w.+-]+\/[\w.+-]+$/.test(contentType) ? contentType : 'application/octet-stream';
}

function filePart(file: SendAttachment, cid?: string): string {
  const ascii = file.filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(file.filename.replace(/\p{Surrogate}/gu, '\ufffd')).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return [
    `Content-Type: ${safeType(file.contentType)}; name="${ascii}"`,
    'Content-Transfer-Encoding: base64',
    ...(cid ? [`Content-ID: <${cid}>`] : []),
    `Content-Disposition: ${cid ? 'inline' : 'attachment'}; filename="${ascii}";${CRLF} filename*=UTF-8''${encoded}`,
    '',
    base64Lines(file.contentBase64),
  ].join(CRLF);
}

const DATA_IMAGE =
  /(<img\b[^<>]{0,2048}?\bsrc\s*=\s*)(["'])data:([a-z0-9.+-]{1,100}\/[a-z0-9.+-]{1,100});base64,([a-z0-9+/=\s]+)\2/gi;

export interface EntityContent {
  text: string;
  html: string | null;
  attachments: SendAttachment[];
}

/** The message body as one MIME entity, in ASCII with CRLF line endings. */
export function buildEntity({ text, html, attachments }: EntityContent): string {
  let body = textPart('plain', text);
  if (html !== null) {
    // Mail clients block data: images but show those attached with a cid:.
    const images: string[] = [];
    const linked = html.replace(
      DATA_IMAGE,
      (_match, prefix: string, quote: string, type: string, data: string) => {
        const cid = `${crypto.randomUUID()}@jmail`;
        const contentBase64 = data.replace(/\s+/g, '');
        const extension = type.split('/')[1]!.replace(/\W.*$/, '');
        images.push(
          filePart(
            {
              filename: `image-${images.length + 1}.${extension}`,
              contentType: type,
              size: 0,
              contentBase64,
            },
            cid,
          ),
        );
        return `${prefix}${quote}cid:${cid}${quote}`;
      },
    );
    const htmlPart = textPart('html', linked);
    body = multipart('alternative', [
      body,
      images.length ? multipart('related', [htmlPart, ...images]) : htmlPart,
    ]);
  }
  return attachments.length
    ? multipart('mixed', [body, ...attachments.map((file) => filePart(file))])
    : body;
}

// ---- Reading ---------------------------------------------------------------

/** Splits an entity into its unfolded headers and its body. */
export function splitEntity(raw: string): { headers: Map<string, string>; body: string } {
  const headers = new Map<string, string>();
  // An entity may start with the blank line, having no headers at all.
  const blank = /^\r?\n|\r?\n\r?\n/.exec(raw);
  const block = blank ? raw.slice(0, blank.index) : raw;
  for (const line of block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    // Two Content-Type headers could make clients disagree on what was signed.
    if (headers.has(name) && name.startsWith('content-')) {
      throw new Error(`Repeated ${name} header`);
    }
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return { headers, body: blank ? raw.slice(blank.index + blank[0].length) : '' };
}

export function parseContentType(value: string | undefined): {
  type: string;
  params: Map<string, string>;
} {
  const [type = ''] = (value ?? 'text/plain').split(';');
  const params = new Map<string, string>();
  for (const m of (value ?? '').matchAll(
    /;\s*([\w*-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s;]*))/g,
  )) {
    const text = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : (m[3] ?? '');
    const name = m[1]!.toLowerCase();
    if (!params.has(name)) params.set(name, text);
  }
  return { type: type.trim().toLowerCase(), params };
}

/** The raw parts of a multipart body. The line break before a boundary belongs to the boundary. */
export function splitParts(body: string, mark: string): string[] {
  const escaped = mark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const delimiter = new RegExp(`(?:^|\\r?\\n)--${escaped}(--)?[ \\t]*(?=\\r?\\n|$)`, 'g');
  const parts: string[] = [];
  let start = -1;
  for (const match of body.matchAll(delimiter)) {
    if (start !== -1) parts.push(body.slice(start, match.index).replace(/^\r?\n/, ''));
    if (match[1]) return parts;
    start = match.index + match[0].length;
  }
  throw new Error('Incomplete message');
}

function decodeBody(raw: string): string {
  const { headers, body } = splitEntity(raw);
  const encoding = headers.get('content-transfer-encoding')?.toLowerCase();
  if (encoding === 'base64') return atob(body.replace(/[^a-z0-9+/=]/gi, ''));
  if (encoding === 'quoted-printable') {
    return body
      .replace(/[ \t]*=\r?\n/g, '')
      .replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
  return body;
}

export type PgpParts =
  { type: 'signed'; content: string; signature: string } | { type: 'encrypted'; message: string };

/**
 * The parts of a PGP/MIME entity, or null if it isn't one. Anything but the
 * exact structure of RFC 3156 is refused, so that extra parts can't pass for
 * something that was signed or encrypted.
 */
export function pgpParts(raw: string): PgpParts | null {
  const { headers, body } = splitEntity(raw);
  const { type, params } = parseContentType(headers.get('content-type'));
  if (type !== 'multipart/signed' && type !== 'multipart/encrypted') return null;
  const parts = splitParts(body, params.get('boundary') ?? '');
  const [first, second] = parts;
  if (parts.length !== 2 || first === undefined || second === undefined) {
    throw new Error('Unexpected message structure');
  }
  const typeOf = (part: string) =>
    parseContentType(splitEntity(part).headers.get('content-type')).type;
  if (type === 'multipart/signed') {
    if (typeOf(second) !== 'application/pgp-signature') return null;
    return { type: 'signed', content: first, signature: decodeBody(second) };
  }
  if (typeOf(first) !== 'application/pgp-encrypted') return null;
  return { type: 'encrypted', message: decodeBody(second) };
}

/** PGP data pasted straight into a text message, as some clients still do. */
export function inlinePgp(text: string | null): 'encrypted' | 'signed' | null {
  const body = text?.trim() ?? '';
  if (/^-----BEGIN PGP MESSAGE-----[^]*-----END PGP MESSAGE-----$/.test(body)) return 'encrypted';
  if (/^-----BEGIN PGP SIGNED MESSAGE-----[^]*-----END PGP SIGNATURE-----$/.test(body)) {
    return 'signed';
  }
  return null;
}
