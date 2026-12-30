import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from './config.js';

// AES-256-GCM. Key is 32 bytes (64 hex chars), validated in config.
const KEY = Buffer.from(config.TOKEN_ENCRYPTION_KEY, 'hex');
const IV_LEN = 12;
const TAG_LEN = 16;

/** Encrypts data for at-rest storage. Returns iv || tag || ciphertext. */
export function encryptBytes(plain: Buffer): Buffer {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]);
}

/** Reverses {@link encryptBytes}. Throws if the payload was tampered with. */
export function decryptBytes(payload: Buffer): Buffer {
  const iv = payload.subarray(0, IV_LEN);
  const tag = payload.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(payload.subarray(IV_LEN + TAG_LEN)), decipher.final()]);
}

/** Encrypts a token for at-rest storage, as base64. */
export function encryptToken(plaintext: string): string {
  return encryptBytes(Buffer.from(plaintext, 'utf8')).toString('base64');
}

/** Reverses {@link encryptToken}. Throws if the payload was tampered with. */
export function decryptToken(payload: string): string {
  return decryptBytes(Buffer.from(payload, 'base64')).toString('utf8');
}
