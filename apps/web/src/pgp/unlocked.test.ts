import type { PrivateKey } from 'openpgp';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { forgetAll, getUnlocked, rememberUnlocked } from './unlocked';

const key = {} as PrivateKey;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  forgetAll();
  vi.useRealTimers();
});

it('locks a key again when its time is up', () => {
  rememberUnlocked('a', key, 5);
  vi.advanceTimersByTime(5 * 60_000 - 1);
  expect(getUnlocked('a')).toBe(key);
  vi.advanceTimersByTime(1);
  expect(getUnlocked('a')).toBeNull();
});

it('does not keep a key when the password is asked every time', () => {
  rememberUnlocked('a', key, 0);
  expect(getUnlocked('a')).toBeNull();
});

it('locks every key on sign-out', () => {
  rememberUnlocked('a', key, 5);
  rememberUnlocked('b', key, -1);
  forgetAll();
  expect(getUnlocked('a')).toBeNull();
  expect(getUnlocked('b')).toBeNull();
});
