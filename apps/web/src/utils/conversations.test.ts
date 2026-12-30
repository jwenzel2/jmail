import type { MessageListResponse, MessageSummary } from '@jmail/shared';
import { describe, expect, it } from 'vitest';
import {
  formatParticipants,
  markConversationSeen,
  removeFromConversation,
  removeFromList,
  rowFor,
  rowUids,
} from './conversations';

const single: MessageSummary = {
  uid: 9,
  subject: 'Hi',
  from: [],
  to: [],
  date: '2026-01-01T00:00:00.000Z',
  seen: true,
  flagged: false,
  answered: false,
  hasAttachments: false,
  preview: '',
  size: 1,
};
const thread: MessageSummary = {
  ...single,
  uid: 5,
  thread: { count: 4, uids: [1, 3, 5], participants: [] },
};
const view: MessageListResponse = {
  folder: 'INBOX',
  total: 10,
  page: 1,
  pageSize: 50,
  messages: [thread, single],
  grouped: true,
};

describe('conversation rows', () => {
  it('finds the row of any message in it', () => {
    expect(rowUids(single)).toEqual([9]);
    expect(rowFor(view.messages, 3)).toBe(thread);
    expect(rowFor(view.messages, 4)).toBeUndefined();
    expect(rowFor(view.messages, null)).toBeUndefined();
  });

  it('names the signed-in user "me"', () => {
    const people = [
      { name: 'Alice', address: 'alice@x' },
      { name: 'Jo', address: 'Jo@x' },
    ];
    expect(formatParticipants(people, 'jo@x')).toBe('Alice, me');
  });

  it('keeps a conversation until its last message is removed', () => {
    const partly = removeFromList(view, new Set([5]));
    expect(partly.total).toBe(10);
    expect(partly.messages[0]).toMatchObject({ uid: 3, thread: { count: 3, uids: [1, 3] } });

    const gone = removeFromList(view, new Set([1, 3, 5]));
    expect(gone.total).toBe(9);
    expect(gone.messages).toEqual([single]);

    expect(removeFromList(view, new Set([77]))).toBe(view);
  });

  it('only removes messages of the given folder from a conversation', () => {
    const conversation = {
      messages: [
        { ...single, uid: 1, folder: 'INBOX' },
        { ...single, uid: 1, folder: 'Sent' },
      ],
    };
    const left = removeFromConversation(conversation, 'Sent', new Set([1])).messages;
    expect(left.map((m) => m.folder)).toEqual(['INBOX']);
  });

  it('marks one message of a conversation read', () => {
    const conversation = {
      messages: [
        { ...single, uid: 1, seen: false, folder: 'INBOX' },
        { ...single, uid: 1, seen: false, folder: 'Sent' },
      ],
    };
    const next = markConversationSeen(conversation, 'INBOX', 1);
    expect(next.messages.map((m) => m.seen)).toEqual([true, false]);
    expect(markConversationSeen(next, 'INBOX', 1)).toBe(next);
  });
});
