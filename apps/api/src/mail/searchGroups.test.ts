import { describe, expect, it, vi } from 'vitest';

vi.mock('./imapPool.js', () => ({
  openMailbox: vi.fn(),
  withImap: vi.fn(),
  withSearchImap: vi.fn(),
}));
vi.mock('../services/rspamd.js', () => ({ isRspamdConfigured: vi.fn(), learn: vi.fn() }));
vi.mock('./folders.js', () => ({ getFolderByRole: vi.fn() }));

const { assignSearchGroups } = await import('./messages.js');

describe('assignSearchGroups', () => {
  it('puts each message in its first matching group, newest first', () => {
    const groups = assignSearchGroups({
      subject: [3, 1],
      body: [1, 2, 5],
      to: [2, 4],
      from: [4, 5, 6],
    });
    expect(groups).toEqual({ subject: [3, 1], body: [5, 2], to: [4], from: [6] });
  });

  it('caps each group without letting dropped matches fall into later groups', () => {
    const groups = assignSearchGroups(
      { subject: [1, 2, 3], body: [1, 2, 3, 4], to: [], from: [] },
      2,
    );
    expect(groups.subject).toEqual([3, 2]);
    expect(groups.body).toEqual([4]);
  });
});
