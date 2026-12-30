import type {
  Conversation,
  ConversationMessage,
  MessageListFilter,
  MessageListResponse,
  MessageListSort,
  MessageSummary,
} from '@jmail/shared';
import type { FetchQueryObject, ImapFlow } from 'imapflow';
import { getFolderByRole, isJunkFolder } from './folders.js';
import { openMailbox, withImap, withSearchImap } from './imapPool.js';
import {
  headerValue,
  isMessageRow,
  listMessageUids,
  messageDate,
  summariesFor,
} from './messages.js';
import {
  addressKey,
  groupThreads,
  parseReferences,
  sortThreads,
  threadParticipants,
  type Thread,
  type ThreadMessage,
} from './threads.js';

type DateSort = 'dateDesc' | 'dateAsc';

/** Conversations are ordered by date only; other sorts list single messages. */
export function isGroupable(sort: MessageListSort): sort is DateSort {
  return sort === 'dateDesc' || sort === 'dateAsc';
}

// ── Thread index ─────────────────────────────────────────────────────────────
//
// Grouping needs the reply headers of every message in a folder. Those never
// change for a given UID, so each folder is read once and afterwards only new
// messages are fetched. Flags are not kept here.

interface FolderIndex {
  uidValidity: string;
  messages: Map<number, ThreadMessage>;
  /** Changes whenever `messages` does. */
  version: number;
  syncedAt: number;
  lastUsed: number;
}

const indexes = new Map<string, FolderIndex>();
const INDEX_MAX_FOLDERS = 200;
const INDEX_IDLE_MS = 30 * 60_000;
let lastVersion = 0;

const indexKey = (sid: string, email: string, folder: string) =>
  [sid, email, folder].join('\x00');

const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [key, index] of indexes) {
    if (now - index.lastUsed > INDEX_IDLE_MS) indexes.delete(key);
  }
}, 60_000);
sweeper.unref();

function readIndex(sid: string, email: string, folder: string): FolderIndex | undefined {
  const key = indexKey(sid, email, folder);
  const index = indexes.get(key);
  if (!index) return undefined;
  index.lastUsed = Date.now();
  // Re-insert so the least recently used folder stays at the front.
  indexes.delete(key);
  indexes.set(key, index);
  return index;
}

const indexFetchQuery: FetchQueryObject = {
  uid: true,
  envelope: true,
  internalDate: true,
  headers: ['date', 'references'],
};

/** Brings the index of the currently selected `folder` up to date. */
async function syncIndex(
  client: ImapFlow,
  sid: string,
  email: string,
  folder: string,
): Promise<FolderIndex> {
  const mailbox = client.mailbox;
  if (!mailbox) throw new Error('mailbox_not_selected');
  const uidValidity = String(mailbox.uidValidity);
  const found = mailbox.exists > 0 ? await client.search({ all: true }, { uid: true }) : [];
  if (!found) throw new Error('imap_search_failed');

  const known = readIndex(sid, email, folder);
  const index: FolderIndex =
    known?.uidValidity === uidValidity
      ? known
      : {
          uidValidity,
          messages: new Map(),
          version: ++lastVersion,
          syncedAt: 0,
          lastUsed: Date.now(),
        };

  const present = new Set(found);
  for (const uid of index.messages.keys()) {
    if (present.has(uid)) continue;
    index.messages.delete(uid);
    index.version = ++lastVersion;
  }

  const missing = found.filter((uid) => !index.messages.has(uid)).sort((a, b) => a - b);
  if (missing.length > 0) {
    // New mail always has the highest UIDs, so one range covers what is missing.
    const range = `${missing[0]}:${missing[missing.length - 1]}`;
    for await (const msg of client.fetch(range, indexFetchQuery, { uid: true })) {
      if (!isMessageRow(msg)) continue;
      const sender = msg.envelope?.from?.[0];
      index.messages.set(msg.uid, {
        uid: msg.uid,
        id: parseReferences(msg.envelope?.messageId)[0] ?? null,
        refs: parseReferences(headerValue(msg.headers, 'references'), msg.envelope?.inReplyTo),
        time: messageDate(msg).getTime(),
        from: sender ? { name: sender.name || null, address: sender.address ?? '' } : null,
        subject: msg.envelope?.subject ?? '',
        recipients: [
          ...(msg.envelope?.to ?? []),
          ...(msg.envelope?.cc ?? []),
          ...(msg.envelope?.bcc ?? []),
        ].flatMap((to) => (to.address ? addressKey(to.address) : [])),
      });
    }
    index.version = ++lastVersion;
  }

  index.syncedAt = Date.now();
  indexes.set(indexKey(sid, email, folder), index);
  while (indexes.size > INDEX_MAX_FOLDERS) {
    const oldest = indexes.keys().next().value;
    if (oldest === undefined) break;
    indexes.delete(oldest);
  }
  return index;
}

// ── Related folders ──────────────────────────────────────────────────────────

/**
 * Folders whose messages complete a conversation listed in `folder`: replies in
 * Sent, and what was filed in the Inbox or Archive. Trash, Junk and Drafts stay
 * on their own, in both directions.
 */
async function relatedFolders(sid: string, email: string, folder: string): Promise<string[]> {
  if (await isJunkFolder(sid, email, folder)) return [];
  for (const role of ['trash', 'drafts'] as const) {
    if ((await getFolderByRole(sid, email, role)) === folder) return [];
  }
  const related: string[] = [];
  for (const role of ['inbox', 'sent', 'archive'] as const) {
    const path = await getFolderByRole(sid, email, role);
    if (path && path !== folder && !related.includes(path)) related.push(path);
  }
  return related;
}

/** Spares related folders a second check when several requests come at once. */
const RELATED_FRESH_MS = 2_000;
/** How long a listing waits for related folders before showing what is known. */
const RELATED_WAIT_MS = 1_500;
const syncing = new Map<string, Promise<void>>();

/** Makes the next listing check every folder again. Call after adding mail to one. */
export function expireConversationFolders(sid: string, email: string): void {
  const prefix = indexKey(sid, email, '');
  for (const [key, index] of indexes) {
    if (key.startsWith(prefix)) index.syncedAt = 0;
  }
}

/** Syncs a related folder on the search connection, sharing a sync already running. */
function syncInBackground(sid: string, email: string, folder: string): Promise<void> {
  const key = indexKey(sid, email, folder);
  let running = syncing.get(key);
  if (!running) {
    running = withSearchImap(sid, email, async (client) => {
      const lock = await openMailbox(client, folder);
      try {
        await syncIndex(client, sid, email, folder);
      } finally {
        lock.release();
      }
    })
      // Best effort: the conversation just lacks that folder until the next try.
      .catch(() => undefined)
      .finally(() => syncing.delete(key));
    syncing.set(key, running);
  }
  return running;
}

/**
 * Refreshes related folders for a listing. This normally takes milliseconds; a
 * large folder's first read continues in the background after a short wait.
 */
async function refreshRelated(sid: string, email: string, related: string[]): Promise<void> {
  const running: Promise<void>[] = [];
  for (const folder of related) {
    const index = readIndex(sid, email, folder);
    if (index && Date.now() - index.syncedAt < RELATED_FRESH_MS) continue;
    running.push(syncInBackground(sid, email, folder));
  }
  if (running.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all(running),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RELATED_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

// ── Grouping ─────────────────────────────────────────────────────────────────

/** Last grouping per folder index, reused until one of its folders changes. */
const groupings = new WeakMap<FolderIndex, { signature: string; threads: Thread[] }>();

function threadsOf(
  sid: string,
  email: string,
  folder: string,
  index: FolderIndex,
  related: readonly string[],
): Thread[] {
  const others = related.flatMap((path) => {
    const other = readIndex(sid, email, path);
    return other ? [{ folder: path, index: other }] : [];
  });
  const signature = [index, ...others.map((o) => o.index)].map((i) => i.version).join(',');
  const cached = groupings.get(index);
  if (cached?.signature === signature) return cached.threads;
  const threads = groupThreads(
    { folder, messages: [...index.messages.values()] },
    others.map((o) => ({ folder: o.folder, messages: [...o.index.messages.values()] })),
  );
  groupings.set(index, { signature, threads });
  return threads;
}

/** The list row for a conversation, from the summaries of its messages in the folder. */
function toRow(
  thread: Thread,
  summaries: ReadonlyMap<number, MessageSummary>,
): MessageSummary | null {
  const own = thread.own.flatMap((member) => summaries.get(member.uid) ?? []);
  const newest = own[own.length - 1];
  if (!newest) return null;
  return {
    ...newest,
    seen: own.every((m) => m.seen),
    flagged: own.some((m) => m.flagged),
    hasAttachments: own.some((m) => m.hasAttachments),
    thread: {
      count: thread.members.length,
      uids: own.map((m) => m.uid),
      participants: threadParticipants(thread),
    },
  };
}

/** Runs `fn` on the folder's conversations that contain a matching message. */
async function withThreads<T>(
  sid: string,
  email: string,
  folder: string,
  filter: MessageListFilter,
  query: string,
  fn: (threads: Thread[], client: ImapFlow) => Promise<T>,
): Promise<T> {
  // All of this uses the pooled connection itself, so it has to finish before
  // the connection is taken below.
  const related = await relatedFolders(sid, email, folder);
  await refreshRelated(sid, email, related);
  const matching =
    filter === 'all' && !query.trim()
      ? null
      : new Set(await listMessageUids(sid, email, folder, filter, query));

  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const index = await syncIndex(client, sid, email, folder);
      const threads = threadsOf(sid, email, folder, index, related);
      return await fn(
        matching ? threads.filter((t) => t.own.some((m) => matching.has(m.uid))) : threads,
        client,
      );
    } finally {
      lock.release();
    }
  });
}

/**
 * One page of a folder's conversations. With a filter or search query, those
 * with at least one matching message are listed, each in full.
 */
export function listConversations(
  sid: string,
  email: string,
  folder: string,
  page: number,
  pageSize: number,
  filter: MessageListFilter,
  sort: DateSort,
  query = '',
): Promise<MessageListResponse> {
  return withThreads(sid, email, folder, filter, query, async (threads, client) => {
    const start = (page - 1) * pageSize;
    const shown = sortThreads(threads, sort).slice(start, start + pageSize);
    const uids = shown.flatMap((thread) => thread.own.map((member) => member.uid));
    const summaries = new Map(
      (await summariesFor(client, sid, email, folder, uids)).map((m) => [m.uid, m]),
    );
    return {
      folder,
      total: threads.length,
      page,
      pageSize,
      messages: shown.flatMap((thread) => toRow(thread, summaries) ?? []),
      grouped: true,
    };
  });
}

/** UIDs of every message in the folder that {@link listConversations} covers. */
export function listConversationUids(
  sid: string,
  email: string,
  folder: string,
  filter: MessageListFilter,
  query: string,
): Promise<number[]> {
  return withThreads(sid, email, folder, filter, query, async (threads) =>
    threads.flatMap((thread) => thread.own.map((member) => member.uid)),
  );
}

/** The whole conversation around one message, or null if the message is gone. */
export async function getConversation(
  sid: string,
  email: string,
  folder: string,
  uid: number,
): Promise<Conversation | null> {
  const related = await relatedFolders(sid, email, folder);
  // A folder read for the first time can take a while, so that happens off the
  // main connection; known ones only need a quick check for new messages.
  await Promise.all(
    related
      .filter((path) => !readIndex(sid, email, path))
      .map((path) => syncInBackground(sid, email, path)),
  );

  return withImap(sid, email, async (client) => {
    const inFolder = async <T>(path: string, fn: () => Promise<T>): Promise<T> => {
      const lock = await openMailbox(client, path);
      try {
        return await fn();
      } finally {
        lock.release();
      }
    };

    for (const path of related) {
      if (!readIndex(sid, email, path)) continue;
      await inFolder(path, () => syncIndex(client, sid, email, path));
    }
    const index = await inFolder(folder, () => syncIndex(client, sid, email, folder));
    const thread = threadsOf(sid, email, folder, index, related).find((t) =>
      t.own.some((member) => member.uid === uid),
    );
    if (!thread) return null;

    const found = new Map<string, ConversationMessage>();
    for (const path of new Set(thread.members.map((member) => member.folder))) {
      const uids = thread.members.filter((m) => m.folder === path).map((m) => m.uid);
      const summaries = await inFolder(path, () => summariesFor(client, sid, email, path, uids));
      for (const m of summaries) found.set(`${path}\x00${m.uid}`, { ...m, folder: path });
    }
    return {
      messages: thread.members.flatMap((m) => found.get(`${m.folder}\x00${m.uid}`) ?? []),
    };
  });
}
