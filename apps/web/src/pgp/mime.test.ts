import { describe, expect, it } from 'vitest';
import { buildEntity, inlinePgp, pgpParts, quotedPrintable, splitParts } from './mime';

const signed = (parts: string[], extra = '') =>
  `From: a@b.c\r\nContent-Type: multipart/signed; protocol="application/pgp-signature"; boundary="x"\r\n${extra}\r\n` +
  parts.map((p) => `--x\r\n${p}\r\n`).join('') +
  '--x--\r\n';
const SIG = 'Content-Type: application/pgp-signature\r\n\r\nSIG';

describe('quotedPrintable', () => {
  it('keeps lines short and never ends one with a space', () => {
    const out = quotedPrintable(`${'é word '.repeat(40)}\nend `);
    for (const line of out.split('\r\n')) {
      expect(line.length).toBeLessThanOrEqual(76);
      expect(line).not.toMatch(/[ \t]$/);
    }
  });
  it('encodes what mail servers would rewrite', () => {
    expect(quotedPrintable('From me\n.\na=b')).toBe('=46rom me\r\n=2E\r\na=3Db');
  });
});

describe('buildEntity', () => {
  it('is pure ASCII with CRLF, and moves inline images out of the HTML', () => {
    const entity = buildEntity({
      text: 'héllo',
      html: '<p>héllo</p><img src="data:image/png;base64,AAAA">',
      attachments: [
        {
          filename: 'ré"s\r\nX: y.pdf',
          contentType: 'bad\r\ntype',
          size: 3,
          contentBase64: 'AAAA',
        },
      ],
    });
    expect(entity).not.toMatch(/[^\t\r\n\x20-\x7e]|[^\r]\n/);
    expect(entity).toContain('multipart/related');
    expect(entity).not.toContain('data:image');
    expect(entity).not.toMatch(/^X: y/m);
  });
});

describe('pgpParts', () => {
  it('returns the signed bytes exactly', () => {
    const content = 'Content-Type: text/plain\r\n\r\nhi  \r\n';
    expect(pgpParts(signed([content, SIG]))).toEqual({ type: 'signed', content, signature: 'SIG' });
  });
  it('refuses anything around the signed part', () => {
    const extra = 'Content-Type: text/plain\r\n\r\nnot signed';
    expect(() => pgpParts(signed([extra, extra, SIG]))).toThrow();
    expect(() => pgpParts(signed([extra, SIG], 'Content-Type: text/html\r\n'))).toThrow();
  });
  it('ignores ordinary messages', () => {
    expect(pgpParts('Content-Type: text/plain\r\n\r\nhi')).toBeNull();
  });
});

describe('splitParts', () => {
  it('needs the closing boundary', () => {
    expect(() => splitParts('--x\r\na\r\n', 'x')).toThrow();
  });
});

describe('inlinePgp', () => {
  it('only accepts text that is nothing but PGP data', () => {
    const block = '-----BEGIN PGP MESSAGE-----\n\nx\n-----END PGP MESSAGE-----';
    expect(inlinePgp(`${block}\n`)).toBe('encrypted');
    expect(inlinePgp(`Look: ${block}`)).toBeNull();
    expect(inlinePgp(null)).toBeNull();
  });
});
