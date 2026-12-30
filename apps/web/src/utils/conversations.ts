import type {
  Conversation,
  MailAddress,
  MessageListResponse,
  MessageSummary,
} from '@jmail/shared';
import { formatAddress } from './format';

/** The messages a list row stands for: its conversation's, or just itself. */
export function rowUids(row: MessageSummary): number[] {
  return row.thread?.uids ?? [row.uid];
}

/** The row that is, or whose conversation contains, message `uid`. */
export function rowFor(
  rows: readonly MessageSummary[],
  uid: number | null,
): MessageSummary | undefined {
  return uid === null ? undefined : rows.find((row) => rowUids(row).includes(uid));
}

/** "Alice, me, Bob" */
export function formatParticipants(participants: readonly MailAddress[], selfEmail: string): string {
  const self = selfEmail.toLowerCase();
  return participants
    .map((p) => (self && p.address.toLowerCase() === self ? 'me' : formatAddress(p)))
    .join(', ');
}

/**
 * Takes messages out of a listing. A conversation keeps its row while any of
 * its messages are left in the folder.
 */
export function removeFromList(
  view: MessageListResponse,
  removed: ReadonlySet<number>,
): MessageListResponse {
  let changed = false;
  const messages = view.messages.flatMap((row) => {
    const uids = rowUids(row);
    const rest = uids.filter((uid) => !removed.has(uid));
    if (rest.length === uids.length) return [row];
    changed = true;
    const newest = rest[rest.length - 1];
    if (newest === undefined || !row.thread) return [];
    const count = row.thread.count - (uids.length - rest.length);
    return [{ ...row, uid: newest, thread: { ...row.thread, uids: rest, count } }];
  });
  if (!changed) return view;
  const gone = view.messages.length - messages.length;
  return { ...view, messages, total: Math.max(0, view.total - gone) };
}

export function removeFromConversation(
  view: Conversation,
  folder: string,
  removed: ReadonlySet<number>,
): Conversation {
  const messages = view.messages.filter((m) => m.folder !== folder || !removed.has(m.uid));
  return messages.length === view.messages.length ? view : { ...view, messages };
}

export function markConversationSeen(view: Conversation, folder: string, uid: number): Conversation {
  const isUnread = (m: Conversation['messages'][number]) =>
    m.folder === folder && m.uid === uid && !m.seen;
  if (!view.messages.some(isUnread)) return view;
  return { ...view, messages: view.messages.map((m) => (isUnread(m) ? { ...m, seen: true } : m)) };
}
