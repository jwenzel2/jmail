import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./imapPool.js', () => ({
  openMailbox: vi.fn(),
  withImap: vi.fn(),
  withSearchImap: vi.fn(),
}));
vi.mock('../services/rspamd.js', () => ({ isRspamdConfigured: vi.fn(), learn: vi.fn() }));
vi.mock('./folders.js', () => ({ getFolderByRole: vi.fn(), isJunkFolder: vi.fn() }));

const { assignSearchGroups, searchMessagesGrouped, toUidSet } = await import('./messages.js');
const pool = await import('./imapPool.js');

describe('assignSearchGroups', () => {
  it('puts each message in its first matching group, following the folder order', () => {
    const groups = assignSearchGroups(
      { subject: [1, 3], to: [2, 3, 4], from: [4, 5, 6] },
      [2, 6, 1, 5, 3, 4],
    );
    expect(groups).toEqual({ subject: [1, 3], to: [2, 4], from: [6, 5] });
  });
});

describe('toUidSet', () => {
  it('collapses runs into ranges', () => {
    expect(toUidSet([9, 1, 3, 2, 7])).toBe('1:3,7,9');
    expect(toUidSet([5])).toBe('5');
  });
});

describe('searchMessagesGrouped', () => {
  // A folder whose UIDs are 1..count; `matches` says which UIDs a field matches.
  function mailbox(count: number, matches: Partial<Record<string, (uid: number) => boolean>>) {
    const all = Array.from({ length: count }, (_, i) => i + 1);
    const inSet = (set: string, uid: number) =>
      set.split(',').some((part) => {
        const [from = 0, to = from] = part.split(':').map(Number);
        return uid >= from && uid <= to;
      });
    const client = {
      capabilities: new Map(),
      search: vi.fn(async (criteria: Record<string, unknown>) => {
        if (criteria.all) return all;
        const field = ['subject', 'to', 'from', 'body'].find((f) => f in criteria) as string;
        return all.filter(
          (uid) => matches[field]?.(uid) && (!criteria.uid || inSet(criteria.uid as string, uid)),
        );
      }),
      fetch: vi.fn(async function* (uids: number[]) {
        for (const uid of uids) {
          yield {
            uid,
            flags: new Set(),
            envelope: { subject: `m${uid}` },
            internalDate: new Date(),
          };
        }
      }),
    };
    vi.mocked(pool.openMailbox).mockResolvedValue({ release: vi.fn() } as never);
    const run = ((_s: string, _e: string, fn: (c: unknown) => unknown) => fn(client)) as never;
    vi.mocked(pool.withImap).mockImplementation(run);
    vi.mocked(pool.withSearchImap).mockImplementation(run);
    return client;
  }
  const search = (...args: [('subject' | 'body' | 'to' | 'from')[], string?]) =>
    searchMessagesGrouped('sid', 'me@example.com', 'INBOX', 'invoice', args[0], {
      cursor: args[1],
    });
  const uidsOf = (page?: { messages: { uid: number }[] }) => page?.messages.map((m) => m.uid);

  beforeEach(() => vi.clearAllMocks());

  it('searches only the header fields it needs', async () => {
    const client = mailbox(5, {});
    const result = await search(['subject', 'to', 'from']);
    expect(client.search.mock.calls.map(([criteria]) => Object.keys(criteria)[0])).toEqual([
      'subject',
      'to',
      'from',
    ]);
    const empty = { messages: [], next: null };
    expect(result).toEqual({ subject: empty, to: empty, from: empty });
    expect(client.fetch).not.toHaveBeenCalled();
  });

  it('pages a header group 20 at a time, newest first, without earlier groups', async () => {
    mailbox(60, { subject: (uid) => uid > 50, to: (uid) => uid > 25 });
    const first = await search(['subject', 'to', 'from']);
    expect(uidsOf(first.subject)).toHaveLength(10);
    expect(first.subject?.next).toBeNull();
    expect(uidsOf(first.to)?.[0]).toBe(50);
    expect(uidsOf(first.to)).toHaveLength(20);
    const second = await search(['to'], first.to?.next ?? undefined);
    expect(uidsOf(second.to)).toEqual([30, 29, 28, 27, 26]);
    expect(second.to?.next).toBeNull();
  });

  it('continues a body search where the previous page stopped', async () => {
    mailbox(1000, { body: (uid) => uid % 40 === 0 });
    const first = await search(['body']);
    expect(uidsOf(first.body)).toHaveLength(20);
    expect(uidsOf(first.body)?.[0]).toBe(1000);
    expect(first.body?.next).toBe('761.240');
    const second = await search(['body'], first.body?.next ?? undefined);
    expect(uidsOf(second.body)).toEqual([200, 160, 120, 80, 40]);
    expect(second.body?.next).toBeNull();
  });

  it('hands back a cursor when the time budget runs out before a match', async () => {
    const client = mailbox(5000, {});
    const now = vi.spyOn(Date, 'now');
    let clock = 1_000_000;
    now.mockImplementation(() => clock);
    const plain = client.search.getMockImplementation()!;
    client.search.mockImplementation(async (criteria) => {
      if (criteria.body) clock += 5_000;
      return plain(criteria);
    });
    const page = await search(['body']);
    now.mockRestore();
    expect(page.body).toEqual({ messages: [], next: '300.4701' });
  });
});
