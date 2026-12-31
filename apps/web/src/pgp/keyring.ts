import type { UserPrefs } from '@jmail/shared';
import type { KeyInfo, Security } from './types';

type PgpPrefs = UserPrefs['pgp'];

/** The own key to sign with and encrypt drafts to: the chosen one if usable, else the first. */
export function primaryKey(keyring: KeyInfo[], prefs: PgpPrefs): KeyInfo | null {
  const usable = keyring.filter((info) => info.own && info.state === 'ok' && info.canEncrypt);
  return usable.find((info) => info.fingerprint === prefs.primaryKey) ?? usable[0] ?? null;
}

export function defaultSecurity(mode: PgpPrefs['defaultMode']): Security {
  return {
    sign: mode === 'sign' || mode === 'signEncrypt',
    encrypt: mode === 'encrypt' || mode === 'signEncrypt',
  };
}

/** The best key for writing to an address: verified before unverified, then the newest. */
export function keyFor(email: string, keyring: KeyInfo[]): KeyInfo | null {
  const address = email.trim().toLowerCase();
  const usable = keyring.filter(
    (info) => info.state === 'ok' && info.canEncrypt && info.emails.includes(address),
  );
  const trust = (info: KeyInfo) => Number(info.own || info.record.verified);
  usable.sort((a, b) => trust(b) - trust(a) || b.created.getTime() - a.created.getTime());
  return usable[0] ?? null;
}

/** "ABCD 1234 …", the way fingerprints are read out and compared. */
export function formatFingerprint(fingerprint: string): string {
  return (fingerprint.toUpperCase().match(/.{1,4}/g) ?? []).join(' ');
}
