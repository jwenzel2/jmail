import type {
  Conversation,
  ConversationMessage,
  MessageListFilter,
  MessageListResponse,
  MessageListSort,
  MessageSummary,
} from '@jmail/shared';
import type { FetchQueryObject, ImapFlow } from 'imapflow';
import {
  loadThreadIndex,
  pruneThreadIndexes,
  saveThreadIndex,
} from '../repositories/threadIndexes.js';
import { getFolderByRole, isJunkFolder } from './folders.js';
import { openMailbox, withImap, withSearchImap } from './imapPool.js';
import {
  headerValue,
  isMessageRow,
  listMessages,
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
//
// An index belongs to the mailbox: all sessions of an account share it, and it
// is stored in the database so that a restart doesn't read every folder again.
// Sessions may sync the same index at once. At worst one of them briefly drops
// a message that arrived after its own search; the next sync adds it back.

interface FolderIndex {
  uidValidity: string;
  messages: Map<number, ThreadMessage>;
  /** Changes whenever `messages` does. */
  version: number;
  /** 0 until it was checked against the mailbox, and when a check is due. */
  syncedAt: number;
  lastUsed: number;
  /** The version last stored, or null when none was. */
  savedVersion: number | null;
  saveTimer: NodeJS.Timeout | null;
}

const indexes = new Map<string, FolderIndex>();
const INDEX_MAX_FOLDERS = 200;
const INDEX_IDLE_MS = 30 * 60_000;
let lastVersion = 0;

const indexKey = (email: string, folder: string) => [email.toLowerCase(), folder].join('\x00');

/**
 * How long changes wait to be stored together, as each time writes the whole
 * index. A restart in between only means reading those few messages again.
 */
const SAVE_DELAY_MS = 60_000;

/** Stores the index if it changed: at once the first time, later in batches. */
function scheduleSave(email: string, folder: string, index: FolderIndex): void {
  if (index.saveTimer || index.savedVersion === index.version) return;
  const save = async () => {
    index.saveTimer = null;
    // Replaced since, because the mailbox was recreated.
    if (indexes.get(indexKey(email, folder)) !== index) return;
    index.savedVersion = index.version;
    try {
      await saveThreadIndex(email, folder, {
        uidValidity: index.uidValidity,
        messages: [...index.messages.values()],
      });
    } catch (err) {
      console.warn('could not store a conversation index:', (err as Error).message);
    }
  };
  index.saveTimer = setTimeout(() => void save(), index.savedVersion === null ? 0 : SAVE_DELAY_MS);
  index.saveTimer.unref();
}

const restoring = new Map<string, Promise<void>>();

/** Loads a folder's stored index, unless it is in memory already. */
function restoreIndex(email: string, folder: string): Promise<void> {
  const key = indexKey(email, folder);
  if (indexes.has(key)) return Promise.resolve();
  let running = restoring.get(key);
  if (!running) {
    running = (async () => {
      const stored = await loadThreadIndex(email, folder);
      if (!stored || indexes.has(key)) return;
      const version = ++lastVersion;
      indexes.set(key, {
        uidValidity: stored.uidValidity,
        messages: new Map(stored.messages.map((message) => [message.uid, message])),
        version,
        syncedAt: 0,
        lastUsed: Date.now(),
        savedVersion: version,
        saveTimer: null,
      });
    })()
      // The folder is then read from the mail server instead.
      .catch((err: unknown) => {
        console.warn('could not load a conversation index:', (err as Error).message);
      })
      .finally(() => restoring.delete(key));
    restoring.set(key, running);
  }
  return running;
}

const pruner = setInterval(() => {
  pruneThreadIndexes().catch(() => undefined);
}, 6 * 60 * 60_000);
pruner.unref();

const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [key, index] of indexes) {
    if (now - index.lastUsed > INDEX_IDLE_MS) indexes.delete(key);
  }
  for (const [key, failure] of failures) {
    if (now - failure.at > FAILED_RETRY_MS) failures.delete(key);
  }
}, 60_000);
sweeper.unref();

function readIndex(email: string, folder: string): FolderIndex | undefined {
  const key = indexKey(email, folder);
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
  email: string,
  folder: string,
): Promise<FolderIndex> {
  const mailbox = client.mailbox;
  if (!mailbox) throw new Error('mailbox_not_selected');
  const uidValidity = String(mailbox.uidValidity);
  const found = mailbox.exists > 0 ? await client.search({ all: true }, { uid: true }) : [];
  if (!found) throw new Error('imap_search_failed');

  const known = readIndex(email, folder);
  const index: FolderIndex =
    known?.uidValidity === uidValidity
      ? known
      : {
          uidValidity,
          messages: new Map(),
          version: ++lastVersion,
          syncedAt: 0,
          lastUsed: Date.now(),
          savedVersion: null,
          saveTimer: null,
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
  indexes.set(indexKey(email, folder), index);
  while (indexes.size > INDEX_MAX_FOLDERS) {
    const oldest = indexes.keys().next().value;
    if (oldest === undefined) break;
    indexes.delete(oldest);
  }
  scheduleSave(email, folder, index);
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
const RELATED_FRESH_MS = 5_000;
/**
 * How long a request waits for a folder that hasn't been read yet, or that just
 * got mail from jmail itself, before going on without it.
 */
const FIRST_READ_WAIT_MS = 1_500;
/**
 * The same for a folder that only needs a check for new mail. That normally
 * takes milliseconds; when the connection is busy or reconnecting, what is
 * already known is shown and the check counts for the next request.
 */
const RECHECK_WAIT_MS = 150;
/**
 * Leaves a folder that repeatedly couldn't be read alone for a while, as each try
 * costs a reconnect. One failure can just be a dropped connection.
 */
const FAILED_RETRY_MS = 60_000;
const FAILED_LIMIT = 2;
const syncing = new Map<string, Promise<void>>();
/** Per session, as one with a bad connection says nothing about the others. */
const failures = new Map<string, { count: number; at: number }>();

/** Makes the mailbox's next listing check every folder again. Call after adding mail to one. */
export function expireConversationFolders(email: string): void {
  const prefix = indexKey(email, '');
  for (const [key, index] of indexes) {
    if (key.startsWith(prefix)) index.syncedAt = 0;
  }
}

/**
 * Syncs a folder on the session's search connection, sharing a sync that any
 * session of the mailbox is already running.
 */
function syncInBackground(sid: string, email: string, folder: string): Promise<void> {
  const key = indexKey(email, folder);
  const failureKey = `${sid}\x00${key}`;
  let running = syncing.get(key);
  if (!running) {
    running = withSearchImap(sid, email, async (client) => {
      const lock = await openMailbox(client, folder);
      try {
        await syncIndex(client, email, folder);
        failures.delete(failureKey);
      } finally {
        lock.release();
      }
    })
      // Best effort: the conversation just lacks that folder until the next try.
      .catch(() => {
        failures.set(failureKey, {
          count: (failures.get(failureKey)?.count ?? 0) + 1,
          at: Date.now(),
        });
      })
      .finally(() => syncing.delete(key));
    syncing.set(key, running);
  }
  return running;
}

/** Waits for `work`, but no longer than `ms`. */
async function waitAtMost(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * Checks related folders for new mail, without holding up the request for long.
 * Returns whether all of them are up to date.
 */
async function refreshRelated(sid: string, email: string, related: string[]): Promise<boolean> {
  const current = await Promise.all(
    related.map(async (folder) => {
      await restoreIndex(email, folder);
      const index = readIndex(email, folder);
      if (index && Date.now() - index.syncedAt < RELATED_FRESH_MS) return true;
      const failure = failures.get(`${sid}\x00${indexKey(email, folder)}`);
      if (
        failure &&
        failure.count >= FAILED_LIMIT &&
        Date.now() - failure.at < FAILED_RETRY_MS
      ) {
        return true; // Nothing more to come any time soon.
      }
      let done = false;
      await waitAtMost(
        index && index.syncedAt > 0 ? RECHECK_WAIT_MS : FIRST_READ_WAIT_MS,
        syncInBackground(sid, email, folder).then(() => {
          done = true;
        }),
      );
      return done && readIndex(email, folder) !== undefined;
    }),
  );
  return current.every(Boolean);
}

// ── Grouping ─────────────────────────────────────────────────────────────────

/** Last grouping per folder index, reused until one of its folders changes. */
const groupings = new WeakMap<FolderIndex, { signature: string; threads: Thread[] }>();

function threadsOf(
  email: string,
  folder: string,
  index: FolderIndex,
  related: readonly string[],
): Thread[] {
  const others = related.flatMap((path) => {
    const other = readIndex(email, path);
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
  fn: (threads: Thread[], client: ImapFlow, complete: boolean) => Promise<T>,
): Promise<T> {
  // All of this uses the pooled connections itself, so it has to finish before
  // one is taken below. The folder's own first read goes first, and stays off
  // the main connection so that opening messages doesn't queue behind it.
  await restoreIndex(email, folder);
  const firstRead = readIndex(email, folder)
    ? undefined
    : syncInBackground(sid, email, folder);
  const related = await relatedFolders(sid, email, folder);
  const [complete] = await Promise.all([refreshRelated(sid, email, related), firstRead]);
  const matching =
    filter === 'all' && !query.trim()
      ? null
      : new Set(await listMessageUids(sid, email, folder, filter, query));

  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const index = await syncIndex(client, email, folder);
      const threads = threadsOf(email, folder, index, related);
      return await fn(
        matching ? threads.filter((t) => t.own.some((m) => matching.has(m.uid))) : threads,
        client,
        complete,
      );
    } finally {
      lock.release();
    }
  });
}

/**
 * One page of a folder's conversations. With a filter or search query, those
 * with at least one matching message are listed, each in full.
 *
 * A large folder's first read can take seconds. Until it is done, browsing gets
 * the plain message list, marked `incomplete` so that clients ask again shortly.
 */
export async function listConversations(
  sid: string,
  email: string,
  folder: string,
  page: number,
  pageSize: number,
  filter: MessageListFilter,
  sort: DateSort,
  query = '',
): Promise<MessageListResponse> {
  await restoreIndex(email, folder);
  if (!query.trim() && !readIndex(email, folder)) {
    const firstRead = syncInBackground(sid, email, folder);
    await waitAtMost(FIRST_READ_WAIT_MS, firstRead);
    if (syncing.has(indexKey(email, folder)) && !readIndex(email, folder)) {
      // Queue the related folders now, ahead of the full scan listMessages starts.
      for (const path of await relatedFolders(sid, email, folder)) {
        if (!readIndex(email, path)) void syncInBackground(sid, email, path);
      }
      const plain = await listMessages(sid, email, folder, page, pageSize, filter, sort);
      return { ...plain, incomplete: true };
    }
  }
  return withThreads(sid, email, folder, filter, query, async (threads, client, complete) => {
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
      ...(complete ? {} : { incomplete: true }),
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
  await restoreIndex(email, folder);
  if (!readIndex(email, folder)) await syncInBackground(sid, email, folder);
  const related = await relatedFolders(sid, email, folder);
  await refreshRelated(sid, email, related);

  return withImap(sid, email, async (client) => {
    const inFolder = async <T>(path: string, fn: () => Promise<T>): Promise<T> => {
      const lock = await openMailbox(client, path);
      try {
        return await fn();
      } finally {
        lock.release();
      }
    };

    const index = await inFolder(folder, () => syncIndex(client, email, folder));
    const thread = threadsOf(email, folder, index, related).find((t) =>
      t.own.some((member) => member.uid === uid),
    );
    if (!thread) return null;

    const found = new Map<string, ConversationMessage>();
    for (const path of new Set(thread.members.map((member) => member.folder))) {
      const uids = thread.members.filter((m) => m.folder === path).map((m) => m.uid);
      const uidValidity = path === folder ? index.uidValidity : readIndex(email, path)?.uidValidity;
      const summaries = await inFolder(path, async () =>
        // UIDs from before the folder was recreated would be other messages now.
        client.mailbox && String(client.mailbox.uidValidity) === uidValidity
          ? summariesFor(client, sid, email, path, uids)
          : [],
      );
      for (const m of summaries) found.set(`${path}\x00${m.uid}`, { ...m, folder: path });
    }
    return {
      messages: thread.members.flatMap((m) => found.get(`${m.folder}\x00${m.uid}`) ?? []),
    };
  });
}
