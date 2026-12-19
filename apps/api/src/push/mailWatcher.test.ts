import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ config: { IMAP_HOST: 'imap.test' } }));
vi.mock('./fcm.js', () => ({ isPushConfigured: () => false }));
vi.mock('./notifications.js', () => ({ notifyNewMail: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: vi.fn() } }));
vi.mock('../mail/messages.js', () => ({ invalidateFolderCache: vi.fn() }));
vi.mock('../mail/imapPool.js', () => ({
  openMailbox: vi.fn(),
  watchInbox: vi.fn(),
  withImap: vi.fn(),
}));
vi.mock('../services/tokens.js', () => ({ getValidAccessToken: vi.fn() }));

const { newUidsAfter, watcherStatus } = await import('./mailWatcher.js');

describe('newUidsAfter', () => {
  it('keeps only UIDs above the last notified one, sorted and unique', () => {
    expect(newUidsAfter([12, 10, 11, 12, 9], 10)).toEqual([11, 12]);
  });

  it('ignores the last message IMAP returns for N:* when nothing is new', () => {
    expect(newUidsAfter([10], 10)).toEqual([]);
  });
});

describe('watcherStatus', () => {
  it('reports an unknown user as inactive with no error', () => {
    expect(watcherStatus('nobody')).toEqual({ active: false, lastError: null, lastErrorAt: null });
  });
});
