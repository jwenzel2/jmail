import { describe, expect, it } from 'vitest';
import {
  addressKey,
  groupThreads,
  parseReferences,
  sortThreads,
  threadParticipants,
  type ThreadMessage,
} from './threads.js';

const msg = (
  uid: number,
  id: string | null,
  refs: string[] = [],
  from = 'a@x',
  time = uid,
): ThreadMessage => ({ uid, id, refs, time, from: { name: null, address: from }, subject: '', recipients: [] });

const uids = (messages: ThreadMessage[]) => messages.map((m) => m.uid);

describe('parseReferences', () => {
  it('collects distinct ids from both headers', () => {
    expect(parseReferences('<a@x> <b@x>', '<b@x>')).toEqual(['<a@x>', '<b@x>']);
    expect(parseReferences(undefined, 'not an id')).toEqual([]);
  });

  it('keeps the start and the end of a very long chain', () => {
    const chain = Array.from({ length: 40 }, (_, i) => `<${i}@x>`);
    const kept = parseReferences(chain.join(' '));
    expect(kept).toHaveLength(12);
    expect(kept[0]).toBe('<0@x>');
    expect(kept.at(-1)).toBe('<39@x>');
  });
});

describe('groupThreads', () => {
  it('groups replies and leaves unrelated messages alone', () => {
    const threads = groupThreads(
      { folder: 'INBOX', messages: [msg(1, '<a>'), msg(2, '<z>'), msg(3, '<b>', ['<a>'])] },
      [],
    );
    expect(sortThreads(threads, 'dateDesc').map((t) => uids(t.own))).toEqual([[1, 3], [2]]);
    expect(sortThreads(threads, 'dateAsc').map((t) => uids(t.own))).toEqual([[2], [1, 3]]);
  });

  it('groups siblings whose parent is missing', () => {
    const messages = [msg(1, '<b>', ['<gone>']), msg(2, '<c>', ['<gone>'])];
    expect(groupThreads({ folder: 'INBOX', messages }, [])).toHaveLength(1);
  });

  it('keeps messages without a Message-ID apart', () => {
    const messages = [msg(1, null), msg(2, null)];
    expect(groupThreads({ folder: 'INBOX', messages }, [])).toHaveLength(2);
  });

  it('connects messages through a sent reply', () => {
    const [thread, ...rest] = groupThreads(
      { folder: 'INBOX', messages: [msg(1, '<a>', [], 'a@x', 10), msg(2, '<c>', ['<b>'], 'a@x', 30)] },
      [{ folder: 'Sent', messages: [msg(1, '<b>', ['<a>'], 'me@x', 20), msg(2, '<other>')] }],
    );
    expect(rest).toEqual([]);
    expect(thread?.members.map((m) => m.folder)).toEqual(['INBOX', 'Sent', 'INBOX']);
    expect(uids(thread?.own ?? [])).toEqual([1, 2]);
    expect(thread && threadParticipants(thread).map((p) => p.address)).toEqual(['a@x', 'me@x']);
  });

  it('counts mail sent to yourself once', () => {
    const [thread] = groupThreads({ folder: 'INBOX', messages: [msg(5, '<a>')] }, [
      { folder: 'Sent', messages: [msg(9, '<a>')] },
    ]);
    expect(thread?.members).toHaveLength(1);
  });

  it('survives references that form a loop', () => {
    const messages = [msg(1, '<a>', ['<b>']), msg(2, '<b>', ['<a>'])];
    expect(groupThreads({ folder: 'INBOX', messages }, [])).toHaveLength(1);
  });
});

describe('replies whose original has another Message-ID', () => {
  const sent = { ...msg(1, '<ours>', [], 'me@x', 10), subject: 'Lunch', recipients: ['pat@gmail.com'] };
  const reply = {
    ...msg(1, '<g1>', ['<rewritten>'], 'pat@gmail.com', 20),
    subject: 'Re: Lunch',
    recipients: ['me@x'],
  };
  const count = (inbox: ThreadMessage, original: ThreadMessage = sent) =>
    groupThreads({ folder: 'INBOX', messages: [inbox] }, [{ folder: 'Sent', messages: [original] }])[0]
      ?.members.length;

  it('matches a reply by subject and correspondent', () => {
    expect(count(reply)).toBe(2);
    expect(count({ ...reply, refs: [], subject: 'RE: re:  lunch' })).toBe(2);
  });

  it('keeps the original when the chain goes on', () => {
    const answer = { ...msg(2, '<ours2>', ['<rewritten>', '<g1>'], 'me@x', 30), subject: 'Re: Lunch' };
    const [thread] = groupThreads({ folder: 'INBOX', messages: [reply] }, [
      { folder: 'Sent', messages: [sent, answer] },
    ]);
    expect(thread?.members.map((m) => m.id)).toEqual(['<ours>', '<g1>', '<ours2>']);
  });

  it('needs a reply, from a recipient, after the original', () => {
    expect(count({ ...reply, subject: 'Lunch' })).toBe(1);
    expect(count({ ...reply, subject: 'Re: Dinner' })).toBe(1);
    expect(count({ ...reply, from: { name: null, address: 'sam@x' } })).toBe(1);
    expect(count({ ...reply, time: 5 })).toBe(1);
    expect(count({ ...reply, time: 60 * 24 * 60 * 60_000 })).toBe(1);
  });

  it('ignores dots and tags in Gmail addresses', () => {
    expect(addressKey('Pat.Lee+jmail@GoogleMail.com')).toBe('patlee@gmail.com');
    expect(addressKey('pat.lee@x.com')).toBe('pat.lee@x.com');
  });
});
