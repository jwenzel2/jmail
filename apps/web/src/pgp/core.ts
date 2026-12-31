import type { PgpBody, PgpKey, SendAttachment } from '@jmail/shared';
import DOMPurify from 'dompurify';
import * as openpgp from 'openpgp';
import PostalMime from 'postal-mime';
import {
  binaryToBytes,
  buildEntity,
  bytesToBase64,
  bytesToBinary,
  inlinePgp,
  parseContentType,
  pgpParts,
  splitEntity,
  type EntityContent,
} from './mime';
import type { KeyInfo, OpenedPgp, Security, SignatureInfo } from './types';

// Everything here runs in the browser. It is loaded on first use (see load.ts)
// because OpenPGP.js is large and most sessions don't need it.

// Encrypted data can expand enormously; stop before it exhausts memory.
openpgp.config.maxDecompressedMessageSize = 100 * 1024 * 1024;

// ---- Keys --------------------------------------------------------------------

const ALGORITHMS: Record<string, string> = {
  rsaEncryptSign: 'RSA',
  eddsaLegacy: 'Ed25519',
  ed25519: 'Ed25519',
  ed448: 'Ed448',
  ecdsa: 'ECDSA',
  dsa: 'DSA',
};

export async function describeKey(record: PgpKey): Promise<KeyInfo> {
  const key = (await openpgp.readKey({ armoredKey: record.publicKey })).toPublic();
  const userIds: string[] = [];
  const emails: string[] = [];
  for (const user of key.users) {
    if (!user.userID) continue;
    // Anyone can append a name to a public key; only count those its owner signed.
    const certified = await user.verify().then(Boolean, () => false);
    if (!certified) continue;
    userIds.push(user.userID.userID);
    const email = (user.userID.email || user.userID.userID).trim().toLowerCase();
    if (/^[^\s@<>]+@[^\s@<>]+$/.test(email)) emails.push(email);
  }

  const expiration = await key.getExpirationTime().catch(() => null);
  const expires = expiration instanceof Date ? expiration : null;
  const revoked = await key.isRevoked().catch(() => false);
  const usable = await key.verifyPrimaryKey().then(
    () => true,
    () => false,
  );
  const { algorithm, bits, curve } = key.getAlgorithmInfo();
  return {
    record,
    key,
    fingerprint: key.getFingerprint(),
    own: record.privateKey !== null,
    userIds: userIds.length ? userIds : key.getUserIDs(),
    emails: [...new Set(emails)],
    created: key.getCreationTime(),
    expires,
    state: revoked
      ? 'revoked'
      : expires && expires.getTime() <= Date.now()
        ? 'expired'
        : usable
          ? 'ok'
          : 'invalid',
    canEncrypt:
      usable &&
      (await key.getEncryptionKey().then(
        () => true,
        () => false,
      )),
    algorithm: `${ALGORITHMS[algorithm] ?? curve ?? algorithm}${bits ? ` ${bits}` : ''}`,
  };
}

/** The keyring; keys that can't be read are left out rather than breaking the rest. */
export async function describeKeys(records: PgpKey[]): Promise<KeyInfo[]> {
  const infos = await Promise.all(records.map((r) => describeKey(r).catch(() => null)));
  return infos.filter((info) => info !== null);
}

export interface NewKey {
  fingerprint: string;
  publicKey: string;
  privateKey: string;
  revocationCertificate: string;
}

export async function generateKey(input: {
  name: string;
  email: string;
  passphrase: string;
  /** 0 for a key that doesn't expire. */
  expiresInYears: number;
}): Promise<NewKey> {
  const { privateKey, publicKey, revocationCertificate } = await openpgp.generateKey({
    // The variant of Curve25519 that GnuPG and Thunderbird can also use.
    type: 'ecc',
    curve: 'ed25519Legacy',
    userIDs: [{ name: input.name || undefined, email: input.email }],
    passphrase: input.passphrase,
    keyExpirationTime: Math.round(input.expiresInYears * 365.25 * 86400),
    format: 'object',
  });
  return {
    fingerprint: publicKey.getFingerprint(),
    publicKey: publicKey.armor(),
    privateKey: privateKey.armor(),
    revocationCertificate,
  };
}

/** Decrypts a private key; null if the passphrase is wrong. */
export async function unlockKey(
  armored: string,
  passphrase: string,
): Promise<openpgp.PrivateKey | null> {
  const privateKey = await openpgp.readPrivateKey({ armoredKey: armored });
  try {
    return await openpgp.decryptKey({ privateKey, passphrase });
  } catch (err) {
    if (/passphrase/i.test(String(err))) return null;
    throw err;
  }
}

export async function lockKey(key: openpgp.PrivateKey, passphrase: string): Promise<string> {
  return (await openpgp.encryptKey({ privateKey: key, passphrase })).armor();
}

export interface ImportedKey {
  fingerprint: string;
  publicKey: string;
  /** Set when the import holds a private key. */
  privateKey: openpgp.PrivateKey | null;
  /** The private key is protected by a passphrase. */
  locked: boolean;
}

/** Reads every key from pasted text or a file, armored or binary. */
export async function readKeys(data: Uint8Array): Promise<ImportedKey[]> {
  const text = new TextDecoder().decode(data);
  const blocks = text.match(
    /-----BEGIN PGP (PUBLIC|PRIVATE) KEY BLOCK-----[^]*?-----END PGP \1 KEY BLOCK-----/g,
  );
  const keys = blocks
    ? (await Promise.all(blocks.map((armoredKeys) => openpgp.readKeys({ armoredKeys })))).flat()
    : await openpgp.readKeys({ binaryKeys: data });
  // A file can hold both halves of a key; the private one includes the public.
  const found = new Map<string, ImportedKey>();
  for (const key of keys) {
    const fingerprint = key.getFingerprint();
    const isPrivate = key.isPrivate();
    if (found.has(fingerprint) && !isPrivate) continue;
    found.set(fingerprint, {
      fingerprint,
      publicKey: key.toPublic().armor(),
      privateKey: isPrivate ? key : null,
      locked: isPrivate && !hasUnprotectedPart(key),
    });
  }
  return [...found.values()];
}

/** Whether any secret part of the key is stored without a passphrase. */
function hasUnprotectedPart(key: openpgp.PrivateKey): boolean {
  return [key, ...key.subkeys].some(
    (part) => (part.keyPacket as openpgp.SecretKeyPacket).isDecrypted() === true,
  );
}

/** Merges newer signatures, expiry dates and revocations into a key we have. */
export async function mergeKey(current: string, update: string): Promise<string> {
  const [key, source] = await Promise.all([
    openpgp.readKey({ armoredKey: current }),
    openpgp.readKey({ armoredKey: update }),
  ]);
  if (key.getFingerprint() !== source.getFingerprint()) throw new Error('Not the same key');
  return (await key.toPublic().update(source.toPublic())).armor();
}

/** Usable keys found in a keyserver's answer that really match the search. */
export async function matchingKeys(
  armored: string,
  search: string,
  source: string,
): Promise<KeyInfo[]> {
  const keys = await openpgp.readKeys({ armoredKeys: armored });
  const infos = await describeKeys(
    keys.slice(0, 20).map((key) => ({
      fingerprint: key.getFingerprint(),
      publicKey: key.toPublic().armor(),
      privateKey: null,
      verified: false,
      source,
      createdAt: new Date().toISOString(),
    })),
  );
  const id = /^0x([0-9a-f]+)$/i.exec(search)?.[1]?.toLowerCase();
  return infos.filter((info) =>
    id
      ? [info.key, ...info.key.subkeys].some((k) => k.getFingerprint().endsWith(id)) ||
        info.key.getKeyIDs().some((keyId) => keyId.toHex() === id)
      : info.emails.includes(search.toLowerCase()),
  );
}

// ---- Writing -------------------------------------------------------------------

/**
 * Signs and/or encrypts a message body. `recipients` are the keys that can read
 * it. `hideRecipients` leaves out which keys those are, which would otherwise
 * tell everyone about the people in Bcc.
 */
export async function protectBody(
  content: EntityContent,
  { sign, encrypt }: Security,
  {
    signingKey,
    recipients,
    hideRecipients = false,
  }: { signingKey: openpgp.PrivateKey | null; recipients: KeyInfo[]; hideRecipients?: boolean },
): Promise<PgpBody> {
  const entity = buildEntity(content);
  const message = await openpgp.createMessage({ binary: binaryToBytes(entity) });
  if (sign && !signingKey) throw new Error('No key to sign with');
  const signingKeys = sign && signingKey ? signingKey : undefined;

  if (encrypt) {
    if (!recipients.length) throw new Error('No keys to encrypt to');
    const encrypted = await openpgp.encrypt({
      message,
      encryptionKeys: recipients.map((r) => r.key),
      signingKeys,
      wildcard: hideRecipients,
    });
    return { type: 'encrypted', content: encrypted as string };
  }

  if (!signingKeys) throw new Error('Nothing to do');
  const signature = (await openpgp.sign({ message, signingKeys, detached: true })) as string;
  const parsed = await openpgp.readSignature({ armoredSignature: signature });
  const hash = (parsed.packets[0] as openpgp.SignaturePacket | undefined)?.hashAlgorithm;
  return {
    type: 'signed',
    content: entity,
    signature,
    hash: openpgp.enums.read(openpgp.enums.hash, hash ?? openpgp.enums.hash.sha512),
  };
}

// ---- Reading -------------------------------------------------------------------

/** Why a message can't be read, in words for the user. */
export class PgpError extends Error {}

export interface OpenedContent {
  html: string | null;
  text: string | null;
  opened: OpenedPgp;
}

/** Same rules as the server's sanitizer (apps/api/src/mail/sanitize.ts). */
function sanitize(html: string, disableLinks: boolean): string {
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName !== 'A') return;
    if (disableLinks) node.removeAttribute('href');
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer nofollow');
  });
  try {
    return DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      ADD_TAGS: ['style'],
      // Keeps a <style> that comes first.
      FORCE_BODY: true,
      FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'option', 'audio', 'video'],
      FORBID_ATTR: ['id', 'name', 'srcset', 'background'],
      ALLOW_DATA_ATTR: false,
      ALLOWED_URI_REGEXP: /^(?:https?|mailto|tel|cid):/i,
    }).replace(/@import\b[^;<]*;?/gi, '');
  } finally {
    DOMPurify.removeAllHooks();
  }
}

/** Turns a verified or decrypted MIME entity into something to show. */
async function readEntity(
  entity: string,
  disableLinks: boolean,
): Promise<{ html: string | null; text: string | null; attachments: SendAttachment[] }> {
  const parsed = await PostalMime.parse(binaryToBytes(entity), {
    attachmentEncoding: 'arraybuffer',
  });
  let html = parsed.html ?? null;
  const attachments: SendAttachment[] = [];
  for (const file of parsed.attachments) {
    const bytes = new Uint8Array(file.content as ArrayBuffer);
    const contentBase64 = bytesToBase64(bytes);
    const cid = file.contentId?.replace(/^<|>$/g, '');
    if (cid && html?.includes(`cid:${cid}`) && /^image\/[\w.+-]+$/.test(file.mimeType)) {
      html = html.replaceAll(`cid:${cid}`, `data:${file.mimeType};base64,${contentBase64}`);
      continue;
    }
    if (!bytes.length) continue;
    attachments.push({
      filename: file.filename || 'attachment',
      contentType: file.mimeType || 'application/octet-stream',
      size: bytes.length,
      contentBase64,
    });
  }
  return {
    html: html === null ? null : sanitize(html, disableLinks),
    text: parsed.text ?? null,
    attachments,
  };
}

async function checkSignature(
  signatures: openpgp.DecryptMessageResult['signatures'],
  keyring: KeyInfo[],
): Promise<SignatureInfo> {
  let result: SignatureInfo = { status: 'none' };
  for (const { keyID, verified, signature } of signatures) {
    // Settle it even when it isn't used, or it counts as an unhandled rejection.
    const outcome = await verified.then(
      () => null,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    const key = keyring.find((info) => info.key.getKeyIDs().some((id) => id.equals(keyID)));
    const packet = (await signature).packets[0] as openpgp.SignaturePacket | undefined;
    if (outcome === null && key) return { status: 'valid', key, date: packet?.created ?? null };
    if (key) {
      result = { status: 'invalid', reason: outcome ?? 'The signature does not match.' };
    } else if (result.status === 'none') {
      const issuer = packet?.issuerFingerprint;
      const id = issuer
        ? Array.from(issuer, (byte) => byte.toString(16).padStart(2, '0')).join('')
        : keyID.toHex();
      result = { status: 'unknown', search: `0x${id}` };
    }
  }
  return result;
}

const publicKeys = (keyring: KeyInfo[]) => keyring.map((info) => info.key);

async function verifyDetached(content: string, armored: string, keyring: KeyInfo[]) {
  // Signatures cover CRLF line endings, whatever the message was stored with.
  const canonical = content.replace(/\r?\n/g, '\r\n');
  const { signatures } = await openpgp.verify({
    message: await openpgp.createMessage({ binary: binaryToBytes(canonical) }),
    signature: await openpgp.readSignature({ armoredSignature: armored }),
    verificationKeys: publicKeys(keyring),
    format: 'binary',
  });
  return checkSignature(signatures, keyring);
}

/** Finds the own keys a message is encrypted to; all of them if it doesn't say. */
function decryptionCandidates(message: openpgp.Message<string>, keyring: KeyInfo[]): KeyInfo[] {
  const own = keyring.filter((info) => info.own);
  const ids = message.getEncryptionKeyIDs();
  // An all-zero ID means the sender left out who can read it.
  if (ids.some((id) => /^0+$/.test(id.toHex()))) return own;
  return own.filter((info) => info.key.getKeyIDs().some((id) => ids.some((i) => i.equals(id))));
}

/** Unlocks the first of the keys the user can; null if they'd rather not. */
export type GetPrivateKey = (candidates: KeyInfo[]) => Promise<openpgp.PrivateKey[] | null>;

/** Decrypts armored data; null if the user didn't unlock a key. */
async function decryptArmored(armored: string, keyring: KeyInfo[], getPrivateKey: GetPrivateKey) {
  const start = armored.indexOf('-----BEGIN PGP MESSAGE-----');
  if (start === -1) throw new PgpError('This message has no encrypted content.');
  const message = await openpgp.readMessage({ armoredMessage: armored.slice(start) });
  const candidates = decryptionCandidates(message, keyring);
  if (!candidates.length) {
    throw new PgpError('This message is not encrypted to any of your keys.');
  }
  const decryptionKeys = await getPrivateKey(candidates);
  if (!decryptionKeys) return null;
  try {
    const { data, signatures } = await openpgp.decrypt({
      message,
      decryptionKeys,
      verificationKeys: publicKeys(keyring),
      format: 'binary',
    });
    return { data: data as Uint8Array, signature: await checkSignature(signatures, keyring) };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new PgpError(`This message could not be decrypted. ${reason}`);
  }
}

/**
 * Decrypts and verifies a message. What it returns comes only from the bytes
 * that were encrypted or signed, never from the rest of the message. Null means
 * the user didn't unlock the key.
 */
export async function openMessage(
  message: { source: Uint8Array } | { inline: string },
  keyring: KeyInfo[],
  getPrivateKey: GetPrivateKey,
  disableLinks: boolean,
): Promise<OpenedContent | null> {
  if ('inline' in message) return openInline(message.inline, keyring, getPrivateKey);

  const parts = pgpParts(bytesToBinary(message.source));
  if (!parts) throw new PgpError('This message is not a valid OpenPGP message.');
  if (parts.type === 'signed') {
    const signature = await verifyDetached(parts.content, parts.signature, keyring);
    const { attachments, ...body } = await readEntity(parts.content, disableLinks);
    return { ...body, opened: { encrypted: false, signature, attachments } };
  }

  const decrypted = await decryptArmored(parts.message, keyring, getPrivateKey);
  if (!decrypted) return null;
  let entity = bytesToBinary(decrypted.data);
  let { signature } = decrypted;
  // Some clients sign first and encrypt the signed message as a whole.
  const inner = parseContentType(splitEntity(entity).headers.get('content-type'));
  if (inner.type === 'multipart/signed' && signature.status === 'none') {
    const signed = pgpParts(entity);
    if (signed?.type === 'signed') {
      signature = await verifyDetached(signed.content, signed.signature, keyring);
      entity = signed.content;
    }
  }
  const { attachments, ...body } = await readEntity(entity, disableLinks);
  return { ...body, opened: { encrypted: true, signature, attachments } };
}

async function openInline(
  text: string,
  keyring: KeyInfo[],
  getPrivateKey: GetPrivateKey,
): Promise<OpenedContent | null> {
  if (inlinePgp(text) === 'signed') {
    const message = await openpgp.readCleartextMessage({ cleartextMessage: text.trim() });
    const { signatures } = await openpgp.verify({ message, verificationKeys: publicKeys(keyring) });
    const signature = await checkSignature(signatures, keyring);
    return {
      html: null,
      text: message.getText(),
      opened: { encrypted: false, signature, attachments: [] },
    };
  }
  const decrypted = await decryptArmored(text.trim(), keyring, getPrivateKey);
  if (!decrypted) return null;
  return {
    html: null,
    text: new TextDecoder().decode(decrypted.data),
    opened: { encrypted: true, signature: decrypted.signature, attachments: [] },
  };
}
