import type { PrivateKey } from 'openpgp';
import { useSyncExternalStore } from 'react';

// Unlocked private keys. They exist only in this page's memory: never stored,
// never sent, and gone when the page closes or the time is up.
const keys = new Map<string, { key: PrivateKey; timer?: ReturnType<typeof setTimeout> }>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();

function changed(): void {
  snapshot = new Set(keys.keys());
  listeners.forEach((listener) => listener());
}

export function getUnlocked(fingerprint: string): PrivateKey | null {
  return keys.get(fingerprint)?.key ?? null;
}

/** Keeps an unlocked key for `minutes` (-1: until the page is closed, 0: not at all). */
export function rememberUnlocked(fingerprint: string, key: PrivateKey, minutes: number): void {
  clearTimeout(keys.get(fingerprint)?.timer);
  if (minutes === 0) return;
  const timer = minutes > 0 ? setTimeout(() => forget(fingerprint), minutes * 60_000) : undefined;
  keys.set(fingerprint, { key, timer });
  changed();
}

export function forget(fingerprint: string): void {
  clearTimeout(keys.get(fingerprint)?.timer);
  if (keys.delete(fingerprint)) changed();
}

export function forgetAll(): void {
  [...keys.keys()].forEach(forget);
}

/** Fingerprints of the keys that are unlocked right now. */
export function useUnlockedKeys(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
  );
}
