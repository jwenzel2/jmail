import type { DownloadMeta } from './messages.js';

/**
 * Response headers for a message part. The sender picks its type and name, so
 * it must never be shown as a page on our origin, where an HTML or SVG file's
 * scripts could act as the user: it is always a download, even without a
 * filename, and is sandboxed in case a browser displays it anyway.
 *
 * The route writes to the raw response, which skips the headers helmet sets.
 */
export function attachmentHeaders(meta: DownloadMeta): Record<string, string> {
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(meta.contentType)
    ? meta.contentType
    : 'application/octet-stream';
  const name = meta.filename || 'attachment';
  // Header values are Latin-1; the full name goes in filename* (RFC 6266).
  const fallback = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(name.replace(/\p{Surrogate}/gu, '\ufffd')).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return {
    'content-type': type,
    'content-disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cache-control': 'private, no-store, max-age=0',
  };
}
