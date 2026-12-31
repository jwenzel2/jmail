import type { PgpBody, PgpKey } from '@jmail/shared';
import type { PrivateKey } from 'openpgp';
import { beforeAll, describe, expect, it } from 'vitest';
import * as pgp from './core';
import { defaultSecurity, keyFor } from './keyring';
import { binaryToBytes } from './mime';
import type { KeyInfo } from './types';

const record = (key: pgp.NewKey, own: boolean, verified = false): PgpKey => ({
  fingerprint: key.fingerprint,
  publicKey: key.publicKey,
  privateKey: own ? key.privateKey : null,
  verified,
  source: 'test',
  createdAt: new Date().toISOString(),
});
const text = { text: 'secret plán', html: null, attachments: [] };

/** The message as the server would assemble it. */
function source(body: PgpBody): Uint8Array {
  const [type, a, b] =
    body.type === 'signed'
      ? ['signed', body.content, `Content-Type: application/pgp-signature\r\n\r\n${body.signature}`]
      : [
          'encrypted',
          'Content-Type: application/pgp-encrypted\r\n\r\nVersion: 1',
          `Content-Type: application/octet-stream\r\n\r\n${body.content}`,
        ];
  return binaryToBytes(
    `Subject: x\r\nContent-Type: multipart/${type}; boundary="b"\r\n\r\n--b\r\n${a}\r\n--b\r\n${b}\r\n--b--\r\n`,
  );
}

let annKey: pgp.NewKey;
let ann: KeyInfo;
let annPrivate: PrivateKey;
let bobKey: pgp.NewKey;
let bobAsContact: KeyInfo;
let bobRing: KeyInfo[];
let bobPrivate: PrivateKey;

beforeAll(async () => {
  const make = (email: string) =>
    pgp.generateKey({ name: '', email, passphrase: 'correct horse', expiresInYears: 2 });
  [annKey, bobKey] = await Promise.all([make('ann@example.com'), make('bob@example.com')]);
  ann = await pgp.describeKey(record(annKey, true));
  bobAsContact = await pgp.describeKey(record(bobKey, false));
  bobRing = await pgp.describeKeys([record(bobKey, true), record(annKey, false)]);
  annPrivate = (await pgp.unlockKey(annKey.privateKey, 'correct horse'))!;
  bobPrivate = (await pgp.unlockKey(bobKey.privateKey, 'correct horse'))!;
});

describe('keys', () => {
  it('protects the private key with the passphrase', async () => {
    expect(await pgp.unlockKey(annKey.privateKey, 'wrong')).toBeNull();
    const [imported] = await pgp.readKeys(new TextEncoder().encode(annKey.privateKey));
    expect(imported).toMatchObject({ locked: true, fingerprint: annKey.fingerprint });
    const [open] = await pgp.readKeys(new TextEncoder().encode(annPrivate.armor()));
    expect(open?.locked).toBe(false);
  });
  it('changes the passphrase', async () => {
    const locked = await pgp.lockKey(
      (await pgp.unlockKey(annKey.privateKey, 'correct horse'))!,
      'another one',
    );
    expect(await pgp.unlockKey(locked, 'correct horse')).toBeNull();
    expect(await pgp.unlockKey(locked, 'another one')).not.toBeNull();
  });
  it('describes keys and finds them by address', () => {
    expect(ann).toMatchObject({ state: 'ok', canEncrypt: true, emails: ['ann@example.com'] });
    expect(keyFor('Bob@Example.com', [ann, bobAsContact])).toBe(bobAsContact);
    expect(keyFor('eve@example.com', [ann, bobAsContact])).toBeNull();
  });
  it('drops keyserver results that do not match the search', async () => {
    expect(await pgp.matchingKeys(annKey.publicKey, 'ann@example.com', 's')).toHaveLength(1);
    expect(await pgp.matchingKeys(annKey.publicKey, 'bob@example.com', 's')).toHaveLength(0);
    expect(await pgp.matchingKeys(annKey.publicKey, `0x${annKey.fingerprint}`, 's')).toHaveLength(
      1,
    );
    expect(await pgp.matchingKeys(annKey.publicKey, `0x${bobKey.fingerprint}`, 's')).toHaveLength(
      0,
    );
  });
});

describe('messages', () => {
  it('signs and verifies', async () => {
    const body = await pgp.protectBody(text, defaultSecurity('sign'), {
      signingKey: annPrivate,
      recipients: [],
    });
    const raw = source(body);
    const result = await pgp.openMessage({ source: raw }, bobRing, async () => null, false);
    expect(result).toMatchObject({
      opened: { encrypted: false, signature: { status: 'valid' } },
    });
    expect(result?.text?.trim()).toBe('secret plán');

    const tampered = binaryToBytes(
      Array.from(raw, (c) => String.fromCharCode(c))
        .join('')
        .replace('secret', 'public'),
    );
    const bad = await pgp.openMessage({ source: tampered }, bobRing, async () => null, false);
    expect(bad?.opened.signature.status).toBe('invalid');

    const stranger = await pgp.openMessage({ source: raw }, [], async () => null, false);
    expect(stranger?.opened.signature).toEqual({
      status: 'unknown',
      search: `0x${annKey.fingerprint}`,
    });
  });

  it('encrypts to the recipient, with a signature inside', async () => {
    const body = await pgp.protectBody(text, defaultSecurity('signEncrypt'), {
      signingKey: annPrivate,
      recipients: [bobAsContact, ann],
      hideRecipients: true,
    });
    expect(body.content).not.toContain('secret');
    const raw = { source: source(body) };
    const result = await pgp.openMessage(raw, bobRing, async () => [bobPrivate], false);
    expect(result).toMatchObject({ opened: { encrypted: true, signature: { status: 'valid' } } });
    expect(result?.text?.trim()).toBe('secret plán');
    // Not unlocked, and not a recipient.
    expect(await pgp.openMessage(raw, bobRing, async () => null, false)).toBeNull();
  });

  it('says so when the message is for someone else', async () => {
    const body = await pgp.protectBody(text, defaultSecurity('encrypt'), {
      signingKey: null,
      recipients: [ann],
    });
    await expect(
      pgp.openMessage({ source: source(body) }, bobRing, async () => [bobPrivate], false),
    ).rejects.toThrow('not encrypted to any of your keys');
  });
});
