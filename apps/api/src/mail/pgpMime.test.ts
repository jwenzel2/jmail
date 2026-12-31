import { describe, expect, it } from 'vitest';
import { pgpMessage } from './pgpMime.js';

const base = Buffer.from(
  'From: a@example.com\r\nSubject: =?UTF-8?Q?a?=\r\n =?UTF-8?Q?b?=\r\nContent-Type: text/plain;\r\n charset=utf-8\r\nContent-Transfer-Encoding: 7bit\r\nMIME-Version: 1.0\r\n\r\nplaceholder',
);

describe('pgpMessage', () => {
  it('keeps the signed part byte for byte and replaces the body headers', () => {
    const content = 'Content-Type: text/plain\r\n\r\nHello  \r\n-- \r\nMe\r\n';
    const raw = pgpMessage(base, {
      type: 'signed',
      content,
      signature: '-----BEGIN PGP SIGNATURE-----\n\nx\n-----END PGP SIGNATURE-----\n',
      hash: 'sha512',
    }).toString('latin1');
    const boundary = /boundary="([^"]+)"/.exec(raw)![1];
    expect(raw).toContain(`\r\n--${boundary}\r\n${content}\r\n--${boundary}\r\n`);
    expect(raw).toContain('micalg="pgp-sha512"');
    expect(raw).toContain('Subject: =?UTF-8?Q?a?=\r\n =?UTF-8?Q?b?=\r\n');
    expect(raw).not.toContain('placeholder');
    expect(raw.split('\r\n\r\n')[0]!.match(/^content-type:/gim)).toHaveLength(1);
    expect(raw).not.toMatch(/[^\r]\n/);
  });

  it('has exactly the two parts of an encrypted message', () => {
    const raw = pgpMessage(base, {
      type: 'encrypted',
      content: '-----BEGIN PGP MESSAGE-----\n\nx\n-----END PGP MESSAGE-----',
    }).toString('latin1');
    const boundary = /boundary="([^"]+)"/.exec(raw)![1]!;
    expect(raw.split(`--${boundary}\r\n`)).toHaveLength(3);
    expect(raw).toContain('Content-Type: application/pgp-encrypted\r\n\r\nVersion: 1');
  });
});
