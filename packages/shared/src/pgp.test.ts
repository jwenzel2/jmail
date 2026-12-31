import { describe, expect, it } from 'vitest';
import { normalizeKeyserver, pgpBodySchema } from './pgp.js';
import { mergePrefs, parsePrefs } from './prefs.js';

describe('normalizeKeyserver', () => {
  it('accepts host names, hkps and https', () => {
    expect(normalizeKeyserver('keys.example.org')).toBe('https://keys.example.org');
    expect(normalizeKeyserver('hkps://keys.example.org/')).toBe('https://keys.example.org');
    expect(normalizeKeyserver(' https://x.org:8443/pks/ ')).toBe('https://x.org:8443/pks');
  });
  it('refuses unencrypted and odd addresses', () => {
    for (const bad of [
      'http://x.org',
      'hkp://x.org',
      'javascript:alert(1)',
      'https://a:b@x.org',
      '',
    ]) {
      expect(normalizeKeyserver(bad)).toBeNull();
    }
  });
});

describe('pgp preferences', () => {
  it('are off by default', () => {
    expect(parsePrefs({}).pgp.defaultMode).toBe('none');
  });
  it('can remove every keyserver', () => {
    expect(mergePrefs({}, { pgp: { keyservers: [] } }).pgp.keyservers).toEqual([]);
  });
});

describe('pgpBodySchema', () => {
  const signed = { type: 'signed', signature: '-----BEGIN PGP SIGNATURE-----', hash: 'sha512' };
  it('takes only content that survives transport unchanged', () => {
    expect(pgpBodySchema.safeParse({ ...signed, content: 'A: b\r\n\r\nhi' }).success).toBe(true);
    expect(pgpBodySchema.safeParse({ ...signed, content: 'bare\nnewline' }).success).toBe(false);
    expect(pgpBodySchema.safeParse({ ...signed, content: 'é' }).success).toBe(false);
  });
});
