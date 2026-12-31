import { randomBytes } from 'node:crypto';
import type { PgpBody } from '@jmail/shared';

const CRLF = '\r\n';

/** The header block of a raw message without the headers describing its body. */
function messageHeaders(raw: Buffer): string {
  const end = raw.indexOf('\r\n\r\n');
  const block = raw.subarray(0, end === -1 ? raw.length : end).toString('latin1');
  return (
    block
      // One entry per header, with its folded lines.
      .split(/\r\n(?![ \t])/)
      .filter((header) => header && !/^(content-[a-z-]+|mime-version):/i.test(header))
      .join(CRLF)
  );
}

/**
 * Puts a body the client signed or encrypted into a PGP/MIME message (RFC
 * 3156). `headersFrom` is a raw message with the wanted headers. The signed
 * part is copied as is: changing any byte would break the signature.
 */
export function pgpMessage(headersFrom: Buffer, body: PgpBody): Buffer {
  const boundary = `----jmail-pgp-${randomBytes(18).toString('hex')}`;
  const [type, ...parts] =
    body.type === 'signed'
      ? [
          `multipart/signed; micalg="pgp-${body.hash}"; protocol="application/pgp-signature"`,
          body.content,
          [
            'Content-Type: application/pgp-signature; name="signature.asc"',
            'Content-Description: OpenPGP digital signature',
            'Content-Disposition: attachment; filename="signature.asc"',
            '',
            toCrlf(body.signature),
          ].join(CRLF),
        ]
      : [
          'multipart/encrypted; protocol="application/pgp-encrypted"',
          ['Content-Type: application/pgp-encrypted', '', 'Version: 1'].join(CRLF),
          [
            'Content-Type: application/octet-stream; name="encrypted.asc"',
            'Content-Description: OpenPGP encrypted message',
            'Content-Disposition: inline; filename="encrypted.asc"',
            '',
            toCrlf(body.content),
          ].join(CRLF),
        ];
  return Buffer.from(
    [
      messageHeaders(headersFrom),
      'MIME-Version: 1.0',
      `Content-Type: ${type};${CRLF} boundary="${boundary}"`,
      '',
      'This is an OpenPGP/MIME message (RFC 4880 and 3156)',
      ...parts.flatMap((part) => [`--${boundary}`, part]),
      `--${boundary}--`,
      '',
    ].join(CRLF),
    'latin1',
  );
}

function toCrlf(text: string): string {
  return text.trimEnd().replace(/\r?\n/g, CRLF);
}
