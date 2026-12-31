import type { MessageDetail, PgpKey, SendAttachment } from '@jmail/shared';
import type { PublicKey } from 'openpgp';

export interface KeyInfo {
  record: PgpKey;
  key: PublicKey;
  fingerprint: string;
  /** Has a private key: belongs to the user. */
  own: boolean;
  /** Names on the key, e.g. "Jo <jo@example.com>". */
  userIds: string[];
  /** Addresses the key's owner has certified, lower-case. */
  emails: string[];
  created: Date;
  expires: Date | null;
  state: 'ok' | 'expired' | 'revoked' | 'invalid';
  canEncrypt: boolean;
  algorithm: string;
}

export interface Security {
  sign: boolean;
  encrypt: boolean;
}

export type SignatureInfo =
  | { status: 'none' }
  /** The key that made it isn't in the keyring. `search` finds it on a keyserver. */
  | { status: 'unknown'; search: string }
  | { status: 'invalid'; reason: string }
  | { status: 'valid'; key: KeyInfo; date: Date | null };

export interface OpenedPgp {
  encrypted: boolean;
  signature: SignatureInfo;
  /** Attachments found inside the signed or encrypted part. */
  attachments: SendAttachment[];
}

/** A message as shown: with `opened`, its content is what was decrypted or verified. */
export type ReadMessage = MessageDetail & { opened?: OpenedPgp };
