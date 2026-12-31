import type {
  AttachmentMeta,
  MailAddress,
  MessageAction,
  MessageDetail,
  MessageListFilter,
  MessageListResponse,
  MessageListSort,
  MessageSummary,
  SpamReportResult,
} from '@jmail/shared';
import type { Readable } from 'node:stream';
import type { FetchMessageObject, FetchQueryObject, ImapFlow, MessageStructureObject } from 'imapflow';
import { simpleParser } from 'mailparser';
import { headerFromBlock } from './compose.js';
import { getFolderByRole, isJunkFolder } from './folders.js';
import { openMailbox, withImap, withSearchImap } from './imapPool.js';
import { isRspamdConfigured, learn, type LearnClass } from '../services/rspamd.js';
import { sanitizeEmailHtml } from './sanitize.js';

type AddressLike = { name?: string | undefined; address?: string | undefined };

function mapAddrs(addrs: AddressLike[] | undefined): MailAddress[] {
  return (addrs || []).map((a) => ({ name: a.name ?? null, address: a.address ?? '' }));
}

/** Walks the BODYSTRUCTURE collecting downloadable attachment/inline parts. */
function collectAttachments(
  node: MessageStructureObject | undefined,
  out: AttachmentMeta[] = [],
): AttachmentMeta[] {
  if (!node) return out;
  if (node.childNodes?.length) {
    for (const child of node.childNodes) collectAttachments(child, out);
    return out;
  }
  const disposition = node.disposition?.toLowerCase();
  const filename = node.dispositionParameters?.filename ?? node.parameters?.name ?? null;
  const isAttachment = disposition === 'attachment';
  const isInlineImage = disposition === 'inline' && node.type?.startsWith('image/');
  if ((isAttachment || isInlineImage || filename) && node.part) {
    out.push({
      partId: node.part,
      filename,
      contentType: node.type ?? 'application/octet-stream',
      size: node.size ?? 0,
      inline: disposition === 'inline',
      contentId: node.id ?? null,
    });
  }
  return out;
}

/** Whether the message as a whole is PGP/MIME signed or encrypted (RFC 3156). */
export function pgpType(node: MessageStructureObject | undefined): 'signed' | 'encrypted' | null {
  const type = node?.type?.toLowerCase();
  const protocol = node?.parameters?.protocol?.toLowerCase();
  if (type === 'multipart/encrypted' && protocol === 'application/pgp-encrypted') {
    return 'encrypted';
  }
  if (type === 'multipart/signed' && protocol === 'application/pgp-signature') return 'signed';
  return null;
}

function hasAttachments(node: MessageStructureObject | undefined): boolean {
  return collectAttachments(node).some((a) => !a.inline);
}

export function parseMessageHeaderDate(value: Date | string | undefined): Date {
  if (!value) return new Date(0);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

export function headerValue(headers: Buffer | undefined, name: string): string | undefined {
  return headers ? headerFromBlock(headers.toString('utf8'), name)?.trim() || undefined : undefined;
}

/** Returns the original RFC 5322 header block without the message body. */
export function extractRawHeaders(source: Buffer): string {
  const text = source.toString('utf8');
  const match = text.match(/\r?\n\r?\n/);
  return match ? text.slice(0, match.index) : text;
}

/**
 * The date a message is listed and sorted by: its Date header, or the server's
 * arrival time when the header is missing or unparseable. Needs only `headers:
 * ['date']` and `internalDate`, so the cold-cache page lookup can order a whole
 * folder without fetching envelopes, and still agree with the full listing.
 */
export function messageDate(msg: FetchMessageObject): Date {
  const headerDate = parseMessageHeaderDate(headerValue(msg.headers, 'date'));
  return headerDate.getTime() !== 0 ? headerDate : parseMessageHeaderDate(msg.internalDate);
}

/**
 * False for the untagged flag-change notices ImapFlow passes through a FETCH
 * when another session changed flags mid-scan: they carry flags but no UID,
 * and would otherwise be listed as blank messages.
 */
export function isMessageRow(msg: FetchMessageObject): boolean {
  return typeof msg.uid === 'number' && msg.uid > 0;
}

function toSummary(msg: FetchMessageObject): MessageSummary {
  const env = msg.envelope;
  const date = messageDate(msg);
  return {
    uid: msg.uid,
    subject: env?.subject ?? '',
    from: mapAddrs(env?.from),
    to: mapAddrs(env?.to),
    date: date.toISOString(),
    seen: msg.flags?.has('\\Seen') ?? false,
    flagged: msg.flags?.has('\\Flagged') ?? false,
    answered: msg.flags?.has('\\Answered') ?? false,
    hasAttachments: msg.bodyStructure ? hasAttachments(msg.bodyStructure) : false,
    preview: '',
    size: msg.size ?? 0,
  };
}

const summaryFetchQuery: FetchQueryObject = {
  uid: true,
  envelope: true,
  flags: true,
  size: true,
  internalDate: true,
  headers: ['date'],
};

// Just enough to order a folder by date (see messageDate).
const dateKeyFetchQuery: FetchQueryObject = {
  uid: true,
  internalDate: true,
  headers: ['date'],
};

// Used only for the hasAttachments filter — bodyStructure is expensive so we
// avoid it on every fetch and request it only when the result is actually needed.
const summaryFetchQueryFull: FetchQueryObject = {
  ...summaryFetchQuery,
  bodyStructure: true,
};

function firstAddress(summary: MessageSummary): string {
  const [addr] = summary.from;
  return (addr?.name || addr?.address || '').toLocaleLowerCase();
}

function normalizedSubject(summary: MessageSummary): string {
  return summary.subject.toLocaleLowerCase();
}

function compareDate(a: MessageSummary, b: MessageSummary): number {
  return Date.parse(a.date) - Date.parse(b.date) || a.uid - b.uid;
}

export interface DateKey {
  uid: number;
  time: number;
}

/**
 * Picks one page of UIDs from a whole folder's date keys, in the same order
 * applyMessageListOptions gives the full listing (date, then UID).
 */
export function pageUidsByDate(
  keys: readonly DateKey[],
  sort: 'dateDesc' | 'dateAsc',
  page: number,
  pageSize: number,
): number[] {
  const asc = (a: DateKey, b: DateKey) => a.time - b.time || a.uid - b.uid;
  const ordered = [...keys].sort(sort === 'dateAsc' ? asc : (a, b) => asc(b, a));
  const start = (page - 1) * pageSize;
  return ordered.slice(start, start + pageSize).map((key) => key.uid);
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base' });
}

export function applyMessageListOptions(
  messages: MessageSummary[],
  filter: MessageListFilter,
  sort: MessageListSort,
): MessageSummary[] {
  const filtered = messages.filter((message) => {
    switch (filter) {
      case 'all':
        return true;
      case 'unread':
        return !message.seen;
      case 'read':
        return message.seen;
      case 'flagged':
        return message.flagged;
      case 'unflagged':
        return !message.flagged;
      case 'answered':
        return message.answered;
      case 'unanswered':
        return !message.answered;
      case 'hasAttachments':
        return message.hasAttachments;
    }
  });

  return [...filtered].sort((a, b) => {
    switch (sort) {
      case 'dateDesc':
        return compareDate(b, a);
      case 'dateAsc':
        return compareDate(a, b);
      case 'fromAsc':
        return compareText(firstAddress(a), firstAddress(b)) || compareDate(b, a);
      case 'fromDesc':
        return compareText(firstAddress(b), firstAddress(a)) || compareDate(b, a);
      case 'subjectAsc':
        return compareText(normalizedSubject(a), normalizedSubject(b)) || compareDate(b, a);
      case 'subjectDesc':
        return compareText(normalizedSubject(b), normalizedSubject(a)) || compareDate(b, a);
      case 'sizeDesc':
        return b.size - a.size || compareDate(b, a);
      case 'sizeAsc':
        return a.size - b.size || compareDate(b, a);
      default:
        return 0;
    }
  });
}

function pageMessages(
  folder: string,
  page: number,
  pageSize: number,
  messages: MessageSummary[],
): MessageListResponse {
  const start = (page - 1) * pageSize;
  return {
    folder,
    total: messages.length,
    page,
    pageSize,
    messages: messages.slice(start, start + pageSize),
  };
}

// ── Folder message cache ─────────────────────────────────────────────────────
//
// Caches MessageSummary arrays per session/folder so pagination, filter
// changes, and re-sorts skip full IMAP scans after the first load.
//
// 'all' bucket   — complete folder listing; serves any filter/sort combination.
// filter bucket  — IMAP SEARCH result for a specific flag filter; only used
//                  when the full 'all' cache hasn't been populated yet.
//
// Invalidated on any mutation and expires after CACHE_TTL_MS.

interface CachedMessages {
  messages: MessageSummary[];
  ts: number;
}

const messageCache = new Map<string, CachedMessages>();
// Whole-folder UID order from the IMAP server's SORT, per date sort. Shares
// keys, TTL and invalidation with messageCache (see the functions below).
const orderCache = new Map<string, { uids: number[]; ts: number }>();
const cacheGenerations = new Map<string, number>();
const CACHE_TTL_MS = 60_000;
// Hard cap on cached folder listings. Each 'all' entry can hold a full folder's
// worth of summaries, so bound the total to keep memory predictable; the
// least-recently-used entry is evicted once the cap is exceeded.
const CACHE_MAX_ENTRIES = 200;

function buildCacheKey(sid: string, email: string, folder: string, bucket: string): string {
  return `${sid}\x00${email}\x00${folder}\x00${bucket}`;
}

function generationKey(sid: string, email: string): string {
  return [sid, email].join(String.fromCharCode(0));
}

function cacheGeneration(sid: string, email: string): number {
  return cacheGenerations.get(generationKey(sid, email)) ?? 0;
}

function readCache(
  sid: string,
  email: string,
  folder: string,
  bucket: string,
): MessageSummary[] | null {
  const key = buildCacheKey(sid, email, folder, bucket);
  const entry = messageCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    messageCache.delete(key);
    return null;
  }
  // Refresh LRU recency: re-insert so this key moves to the end of the Map.
  messageCache.delete(key);
  messageCache.set(key, entry);
  return entry.messages;
}

function writeCache(
  sid: string,
  email: string,
  folder: string,
  bucket: string,
  messages: MessageSummary[],
): void {
  const key = buildCacheKey(sid, email, folder, bucket);
  messageCache.delete(key);
  messageCache.set(key, { messages, ts: Date.now() });
  // Evict the oldest entries (front of the Map) once over the cap.
  while (messageCache.size > CACHE_MAX_ENTRIES) {
    const oldest = messageCache.keys().next().value;
    if (oldest === undefined) break;
    messageCache.delete(oldest);
  }
}

function readOrder(sid: string, email: string, folder: string, sort: DateSort): number[] | null {
  const key = buildCacheKey(sid, email, folder, sort);
  const entry = orderCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    orderCache.delete(key);
    return null;
  }
  return entry.uids;
}

function writeOrder(
  sid: string,
  email: string,
  folder: string,
  sort: DateSort,
  uids: number[],
): void {
  const key = buildCacheKey(sid, email, folder, sort);
  orderCache.delete(key);
  orderCache.set(key, { uids, ts: Date.now() });
  while (orderCache.size > CACHE_MAX_ENTRIES) {
    const oldest = orderCache.keys().next().value;
    if (oldest === undefined) break;
    orderCache.delete(oldest);
  }
}

function deleteCachedByPrefix(prefix: string): void {
  for (const cache of [messageCache, orderCache]) {
    for (const key of cache.keys()) {
      if (key.startsWith(prefix)) cache.delete(key);
    }
  }
}

// Actively drop expired entries so idle/abandoned sessions don't retain their
// cached folder listings until a read that may never come. Mirrors the IMAP
// pool sweeper in imapPool.ts.
const cacheSweeper = setInterval(() => {
  const now = Date.now();
  for (const cache of [messageCache, orderCache]) {
    for (const [key, entry] of cache) {
      if (now - entry.ts > CACHE_TTL_MS) cache.delete(key);
    }
  }
}, CACHE_TTL_MS);
cacheSweeper.unref();

/** Clears all cached message lists for a session. Call after any mailbox mutation. */
export function invalidateFolderCache(sid: string, email: string): void {
  const generation = generationKey(sid, email);
  const nextGeneration = (cacheGenerations.get(generation) ?? 0) + 1;
  cacheGenerations.delete(generation);
  cacheGenerations.set(generation, nextGeneration);
  while (cacheGenerations.size > CACHE_MAX_ENTRIES) {
    const oldest = cacheGenerations.keys().next().value;
    if (oldest === undefined) break;
    cacheGenerations.delete(oldest);
  }
  deleteCachedByPrefix(`${sid}\x00${email}\x00`);
}

/** Drops cached listings for one folder while preserving unrelated folders. */
function invalidateMessageFolderCache(sid: string, email: string, folder: string): void {
  deleteCachedByPrefix(`${sid}\x00${email}\x00${folder}\x00`);
}

/** Removes messages from every cached view of a source folder after MOVE/DELETE. */
function removeCachedMessages(
  sid: string,
  email: string,
  folder: string,
  uids: readonly number[],
): void {
  const prefix = `${sid}\x00${email}\x00${folder}\x00`;
  const removed = new Set(uids);
  for (const [key, entry] of messageCache) {
    if (!key.startsWith(prefix)) continue;
    entry.messages = entry.messages.filter((message) => !removed.has(message.uid));
    entry.ts = Date.now();
  }
  for (const [key, entry] of orderCache) {
    if (!key.startsWith(prefix)) continue;
    entry.uids = entry.uids.filter((uid) => !removed.has(uid));
    entry.ts = Date.now();
  }
}

/**
 * Updates the 'all' cache bucket to reflect a message being marked \Seen,
 * and drops any flag-filter buckets that are now stale (e.g. 'unread').
 * Called by getMessage after a successful \Seen flag write.
 */
function markCachedMessageSeen(sid: string, email: string, folder: string, uid: number): void {
  const allKey = buildCacheKey(sid, email, folder, 'all');
  const prefix = `${sid}\x00${email}\x00${folder}\x00`;
  for (const [key, entry] of messageCache) {
    if (!key.startsWith(prefix)) continue;
    if (key === allKey) {
      const msg = entry.messages.find((m) => m.uid === uid);
      if (msg) msg.seen = true;
    } else {
      messageCache.delete(key);
    }
  }
}

/**
 * Returns matching UIDs via IMAP SEARCH for flag-based filters, avoiding a
 * full mailbox scan. Returns null for filters with no direct IMAP equivalent.
 */
async function searchByFlag(
  client: ImapFlow,
  filter: MessageListFilter,
): Promise<number[] | null> {
  switch (filter) {
    case 'unread':     return (await client.search({ seen: false }, { uid: true })) || [];
    case 'read':       return (await client.search({ seen: true }, { uid: true })) || [];
    case 'flagged':    return (await client.search({ flagged: true }, { uid: true })) || [];
    case 'unflagged':  return (await client.search({ flagged: false }, { uid: true })) || [];
    case 'answered':   return (await client.search({ answered: true }, { uid: true })) || [];
    case 'unanswered': return (await client.search({ answered: false }, { uid: true })) || [];
    default:           return null;
  }
}

// Tracks in-flight background fills so duplicate scans are not started.
const backgroundFillInProgress = new Set<string>();

/**
 * Populates the 'all' message cache for a folder using the search connection
 * so the main connection stays free. Fires-and-forgets — callers use void.
 */
async function backgroundFillCache(sid: string, email: string, folder: string): Promise<void> {
  const key = `${sid}\x00${email}\x00${folder}`;
  if (backgroundFillInProgress.has(key) || readCache(sid, email, folder, 'all')) return;
  backgroundFillInProgress.add(key);
  const startedAtGeneration = cacheGeneration(sid, email);
  try {
    await withSearchImap(sid, email, async (client) => {
      const lock = await openMailbox(client, folder);
      try {
        if (readCache(sid, email, folder, 'all')) return;
        const messages: MessageSummary[] = [];
        for await (const msg of client.fetch('1:*', summaryFetchQuery)) {
          if (isMessageRow(msg)) messages.push(toSummary(msg));
        }
        // A new-mail event may invalidate this folder while the full scan is
        // running. Never let that older scan repopulate the cache afterward.
        if (cacheGeneration(sid, email) === startedAtGeneration) {
          writeCache(sid, email, folder, 'all', messages);
        }
      } finally {
        lock.release();
      }
    });
  } catch {
    // best effort; next request will retry
  } finally {
    backgroundFillInProgress.delete(key);
  }
}

type DateSort = 'dateDesc' | 'dateAsc';

const atom = (value: string) => ({ type: 'ATOM', value });

/**
 * The selected mailbox's UIDs in date order, sorted by the IMAP server (RFC
 * 5256 SORT on DATE: the Date header, or arrival time when it is missing or
 * unparseable). Null when the server can't SORT.
 *
 * ImapFlow has no SORT command, so this uses its exec(), the same internal
 * call its SEARCH is built on. If a future ImapFlow drops it, this returns
 * null and listings fall back to ordering the folder themselves.
 */
async function serverSortedUids(client: ImapFlow, sort: DateSort): Promise<number[] | null> {
  type Untagged = { attributes?: { value?: unknown }[] } | undefined;
  type Exec = (
    command: string,
    attributes: unknown[],
    options: { untagged: Record<string, (untagged: Untagged) => Promise<void>> },
  ) => Promise<{ next: () => void }>;
  const exec = (client as unknown as { exec?: Exec }).exec;
  if (!client.capabilities.has('SORT') || typeof exec !== 'function') return null;

  const uids: number[] = [];
  const criteria = sort === 'dateDesc' ? [atom('REVERSE'), atom('DATE')] : [atom('DATE')];
  try {
    const response = await exec.call(client, 'UID SORT', [criteria, atom('UTF-8'), atom('ALL')], {
      untagged: {
        SORT: async (untagged) => {
          for (const attribute of untagged?.attributes ?? []) {
            const uid = Number(attribute.value);
            if (Number.isSafeInteger(uid) && uid > 0) uids.push(uid);
          }
        },
      },
    });
    response.next();
  } catch {
    return null;
  }
  return uids;
}

function orderedPage(
  uids: readonly number[],
  byUid: ReadonlyMap<number, MessageSummary>,
): MessageSummary[] {
  return uids.flatMap((uid) => byUid.get(uid) ?? []);
}

/**
 * The unfiltered date views (the usual Inbox view), in the IMAP server's own
 * SORT order. Both a cold and a cached page use that one order, so the list
 * never reshuffles between them, and the server answers from its index
 * instead of jmail reading every message's Date header. Null when the server
 * can't SORT; the caller then orders the folder itself.
 */
async function listByServerDate(
  sid: string,
  email: string,
  folder: string,
  page: number,
  pageSize: number,
  sort: DateSort,
): Promise<MessageListResponse | null> {
  const start = (page - 1) * pageSize;
  const response = (order: number[], messages: MessageSummary[]): MessageListResponse => ({
    folder,
    total: order.length,
    page,
    pageSize,
    messages,
  });

  const cachedOrder = readOrder(sid, email, folder, sort);
  const cachedAll = readCache(sid, email, folder, 'all');
  if (cachedOrder && cachedAll) {
    const pageUids = cachedOrder.slice(start, start + pageSize);
    const byUid = new Map(cachedAll.map((message) => [message.uid, message]));
    if (pageUids.every((uid) => byUid.has(uid))) {
      return response(cachedOrder, orderedPage(pageUids, byUid));
    }
  }

  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      let order = readOrder(sid, email, folder, sort);
      if (!order) {
        order = await serverSortedUids(client, sort);
        if (!order) return null;
        writeOrder(sid, email, folder, sort, order);
      }
      const pageUids = order.slice(start, start + pageSize);
      const onPage = new Set(pageUids);
      const byUid = new Map<number, MessageSummary>();
      for (const message of readCache(sid, email, folder, 'all') ?? []) {
        if (onPage.has(message.uid)) byUid.set(message.uid, message);
      }
      const missing = pageUids.filter((uid) => !byUid.has(uid));
      if (missing.length > 0) {
        for await (const msg of client.fetch(missing, summaryFetchQuery, { uid: true })) {
          if (isMessageRow(msg)) byUid.set(msg.uid, toSummary(msg));
        }
        // Fill the full cache for later pages, filters and other sorts.
        void backgroundFillCache(sid, email, folder);
      }
      return response(order, orderedPage(pageUids, byUid));
    } finally {
      lock.release();
    }
  });
}

/** Lists a filtered and sorted page of messages. */
export async function listMessages(
  sid: string,
  email: string,
  folder: string,
  page: number,
  pageSize: number,
  filter: MessageListFilter,
  sort: MessageListSort,
): Promise<MessageListResponse> {
  if (filter === 'all' && (sort === 'dateDesc' || sort === 'dateAsc')) {
    const listed = await listByServerDate(sid, email, folder, page, pageSize, sort);
    if (listed) return listed;
  }

  // Full-folder cache serves any filter/sort — except 'hasAttachments', which needs
  // bodyStructure that is not populated in the normal (lightweight) full cache.
  const fullCache = readCache(sid, email, folder, 'all');
  if (fullCache && filter !== 'hasAttachments') {
    return pageMessages(folder, page, pageSize, applyMessageListOptions(fullCache, filter, sort));
  }

  // 'hasAttachments' filter uses its own cache bucket (full scan with bodyStructure).
  if (filter === 'hasAttachments') {
    const haCache = readCache(sid, email, folder, 'hasAttachments');
    if (haCache) {
      return pageMessages(folder, page, pageSize, applyMessageListOptions(haCache, filter, sort));
    }
  }

  // Flag-specific cache populated by a prior IMAP SEARCH run (flag filters only).
  if (filter !== 'all' && filter !== 'hasAttachments') {
    const filterCache = readCache(sid, email, folder, filter);
    if (filterCache) {
      return pageMessages(folder, page, pageSize, applyMessageListOptions(filterCache, filter, sort));
    }
  }

  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const mbox = client.mailbox;
      if (!mbox || mbox.exists === 0) {
        writeCache(sid, email, folder, 'all', []);
        return { folder, total: 0, page, pageSize, messages: [] };
      }

      // 'hasAttachments' requires bodyStructure — full scan, own cache bucket.
      if (filter === 'hasAttachments') {
        const messages: MessageSummary[] = [];
        for await (const msg of client.fetch('1:*', summaryFetchQueryFull)) {
          if (isMessageRow(msg)) messages.push(toSummary(msg));
        }
        writeCache(sid, email, folder, 'hasAttachments', messages);
        // Also seed the 'all' cache while we have the full data.
        if (!readCache(sid, email, folder, 'all')) {
          writeCache(sid, email, folder, 'all', messages);
        }
        return pageMessages(folder, page, pageSize, applyMessageListOptions(messages, filter, sort));
      }

      // Flag-based filters: IMAP SEARCH pre-filters UIDs so we only fetch the
      // matching subset instead of scanning the whole mailbox.
      const flagUids = await searchByFlag(client, filter);
      if (flagUids !== null) {
        if (flagUids.length === 0) {
          writeCache(sid, email, folder, filter, []);
          return { folder, total: 0, page, pageSize, messages: [] };
        }
        const messages: MessageSummary[] = [];
        for await (const msg of client.fetch(flagUids, summaryFetchQuery, { uid: true })) {
          if (isMessageRow(msg)) messages.push(toSummary(msg));
        }
        writeCache(sid, email, folder, filter, messages);
        return pageMessages(folder, page, pageSize, applyMessageListOptions(messages, filter, sort));
      }

      // 'all' filter, date sort, cold cache, and the server can't SORT (see
      // listByServerDate). Order the whole folder by date
      // using only each message's Date header and arrival time, then fetch
      // full summaries for just this page. Delivery (sequence) order is not
      // date order: moved, imported or late-delivered mail would put the wrong
      // messages on the page, and the list would reshuffle once the full cache
      // below is ready. Populate that cache in the background for later pages,
      // filters and sorts.
      if (sort === 'dateDesc' || sort === 'dateAsc') {
        const keys: DateKey[] = [];
        for await (const msg of client.fetch('1:*', dateKeyFetchQuery)) {
          if (isMessageRow(msg)) keys.push({ uid: msg.uid, time: messageDate(msg).getTime() });
        }
        const total = keys.length;
        const uids = pageUidsByDate(keys, sort, page, pageSize);
        const messages: MessageSummary[] = [];
        if (uids.length > 0) {
          for await (const msg of client.fetch(uids, summaryFetchQuery, { uid: true })) {
            if (isMessageRow(msg)) messages.push(toSummary(msg));
          }
        }
        messages.sort(sort === 'dateDesc' ? (a, b) => compareDate(b, a) : (a, b) => compareDate(a, b));

        void backgroundFillCache(sid, email, folder);

        return { folder, total, page, pageSize, messages };
      }

      // 'all' filter, non-date sort, cold cache: full scan required for correct ordering.
      const messages: MessageSummary[] = [];
      for await (const msg of client.fetch('1:*', summaryFetchQuery)) {
        if (isMessageRow(msg)) messages.push(toSummary(msg));
      }
      writeCache(sid, email, folder, 'all', messages);
      return pageMessages(folder, page, pageSize, applyMessageListOptions(messages, filter, sort));
    } finally {
      lock.release();
    }
  });
}

/**
 * Fetches and parses a single message. Marks it \Seen unless `peek` is set
 * (the body is always fetched with BODY.PEEK, so peeking leaves flags alone).
 * Links in Junk messages are removed.
 */
export async function getMessage(
  sid: string,
  email: string,
  folder: string,
  uid: number,
  { peek = false }: { peek?: boolean } = {},
): Promise<MessageDetail | null> {
  const disableLinks = await isJunkFolder(sid, email, folder);
  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const msg = await client.fetchOne(
        `${uid}`,
        {
          uid: true,
          envelope: true,
          flags: true,
          source: true,
          bodyStructure: true,
          internalDate: true,
        },
        { uid: true },
      );
      if (!msg || !msg.source) return null;

      const parsed = await simpleParser(msg.source);

      const wasSeen = msg.flags?.has('\\Seen') ?? false;
      if (!wasSeen && !peek) {
        try {
          await client.messageFlagsAdd(`${uid}`, ['\\Seen'], { uid: true });
          markCachedMessageSeen(sid, email, folder, uid);
        } catch {
          /* best effort */
        }
      }

      const html = parsed.html
        ? sanitizeEmailHtml(parsed.html, { disableLinks })
        : parsed.textAsHtml
          ? sanitizeEmailHtml(parsed.textAsHtml, { disableLinks })
          : null;
      const env = msg.envelope;
      const date = parseMessageHeaderDate(parsed.date);

      return {
        uid: msg.uid,
        folder,
        messageId: env?.messageId ?? null,
        subject: env?.subject ?? '',
        from: mapAddrs(env?.from),
        to: mapAddrs(env?.to),
        cc: mapAddrs(env?.cc),
        bcc: mapAddrs(env?.bcc),
        replyTo: mapAddrs(env?.replyTo),
        date: date.toISOString(),
        seen: wasSeen || !peek,
        flagged: msg.flags?.has('\\Flagged') ?? false,
        html,
        text: parsed.text ?? null,
        rawHeaders: extractRawHeaders(msg.source),
        attachments: collectAttachments(msg.bodyStructure),
        inReplyTo: parsed.inReplyTo ?? null,
        references: Array.isArray(parsed.references)
          ? parsed.references.join(' ')
          : (parsed.references ?? null),
        pgp: pgpType(msg.bodyStructure),
      } satisfies MessageDetail;
    } finally {
      lock.release();
    }
  });
}

/** Downloads the original RFC 5322 message source as an .eml buffer. */
export async function downloadMessageSource(
  sid: string,
  email: string,
  folder: string,
  uid: number,
): Promise<Buffer | null> {
  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const msg = await client.fetchOne(`${uid}`, { source: true }, { uid: true });
      return msg && msg.source ? msg.source : null;
    } finally {
      lock.release();
    }
  });
}

export interface DownloadMeta {
  filename: string | null;
  contentType: string;
}

/**
 * Streams a single message part to `sink` without buffering the whole
 * attachment in memory. The IMAP mailbox lock (and the per-session connection)
 * is held until `sink` resolves, so the sink must fully consume/pipe the stream
 * before returning. Returns false if the part is not found.
 */
export async function streamAttachment(
  sid: string,
  email: string,
  folder: string,
  uid: number,
  partId: string,
  sink: (meta: DownloadMeta, content: Readable) => Promise<void>,
): Promise<boolean> {
  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const dl = await client.download(`${uid}`, partId, { uid: true });
      // imapflow resolves with an empty object (no content) when the part is missing.
      if (!dl.content) return false;
      await sink(
        {
          filename: dl.meta.filename ?? null,
          contentType: dl.meta.contentType ?? 'application/octet-stream',
        },
        dl.content,
      );
      return true;
    } finally {
      lock.release();
    }
  });
}

/** How many raw messages are submitted to Rspamd concurrently. */
const RSPAMD_LEARN_CONCURRENCY = 4;

/** Fetches the raw RFC 5322 source of each UID in the currently locked mailbox. */
async function fetchSources(client: ImapFlow, uids: number[]): Promise<Buffer[]> {
  const sources: Buffer[] = [];
  for await (const msg of client.fetch(uids, { source: true }, { uid: true })) {
    if (msg.source) sources.push(msg.source);
  }
  return sources;
}

/** Submits messages to Rspamd, counting accepted vs failed learns. */
async function learnSources(
  kind: LearnClass,
  sources: Buffer[],
  email: string,
): Promise<{ learned: number; failed: number }> {
  let learned = 0;
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const source = sources[next++] as Buffer;
      try {
        await learn(kind, source, email);
        learned++;
      } catch (err) {
        failed++;
        console.warn(`rspamd learn${kind} failed for ${email}: ${(err as Error).message}`);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(RSPAMD_LEARN_CONCURRENCY, sources.length) }, worker),
  );
  return { learned, failed };
}

/**
 * Applies a bulk action to messages by UID. For markSpam / notSpam the raw
 * messages are also submitted to Rspamd's /learnspam or /learnham, and the
 * learn counts are returned; other actions return null.
 */
export async function applyAction(
  sid: string,
  email: string,
  action: MessageAction,
): Promise<SpamReportResult | null> {
  // Resolve any role-based target folder BEFORE opening the action connection.
  // getFolderByRole runs its own withImap; calling it inside the block below
  // would re-enter the per-session pool while we already hold the connection,
  // deadlocking on the per-connection mutex (the request — and every later
  // request for the session — would then hang until the process restarts).
  let trash: string | null = null;
  let junk: string | null = null;
  let inbox = 'INBOX';
  if (action.action === 'delete') {
    trash = await getFolderByRole(sid, email, 'trash');
  } else if (action.action === 'markSpam') {
    junk = await getFolderByRole(sid, email, 'junk');
  } else if (action.action === 'notSpam') {
    inbox = (await getFolderByRole(sid, email, 'inbox')) ?? 'INBOX';
  }

  const learnKind: LearnClass | null =
    action.action === 'markSpam' ? 'spam' : action.action === 'notSpam' ? 'ham' : null;
  const learnEnabled = learnKind !== null && isRspamdConfigured();
  let sources: Buffer[] = [];

  await withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, action.folder);
    try {
      const uids = action.uids;
      // Read the raw messages before moving them: afterwards they have new,
      // server-assigned UIDs in the destination folder.
      if (learnEnabled) sources = await fetchSources(client, uids);
      switch (action.action) {
        case 'markSeen':
          await client.messageFlagsAdd(uids, ['\\Seen'], { uid: true });
          break;
        case 'markUnseen':
          await client.messageFlagsRemove(uids, ['\\Seen'], { uid: true });
          break;
        case 'flag':
          await client.messageFlagsAdd(uids, ['\\Flagged'], { uid: true });
          break;
        case 'unflag':
          await client.messageFlagsRemove(uids, ['\\Flagged'], { uid: true });
          break;
        case 'move':
          if (action.targetFolder)
            await client.messageMove(uids, action.targetFolder, { uid: true });
          break;
        case 'delete': {
          if (trash && trash !== action.folder) {
            await client.messageMove(uids, trash, { uid: true });
          } else {
            await client.messageDelete(uids, { uid: true });
          }
          break;
        }
        // Moving in/out of Junk; Rspamd learning happens below.
        case 'markSpam': {
          if (junk && junk !== action.folder) await client.messageMove(uids, junk, { uid: true });
          break;
        }
        case 'notSpam': {
          if (inbox !== action.folder) await client.messageMove(uids, inbox, { uid: true });
          break;
        }
      }
    } finally {
      lock.release();
    }
  });

  if (action.action === 'delete') {
    removeCachedMessages(sid, email, action.folder, action.uids);
    if (trash && trash !== action.folder) {
      // Destination UIDs are server-assigned, so its cached listing cannot be
      // updated from the source UIDs and must be refreshed on next visit.
      invalidateMessageFolderCache(sid, email, trash);
    }
  } else if (action.action === 'move' && action.targetFolder) {
    removeCachedMessages(sid, email, action.folder, action.uids);
    invalidateMessageFolderCache(sid, email, action.targetFolder);
  } else {
    invalidateFolderCache(sid, email);
  }

  if (learnKind === null) return null;
  const counts = learnEnabled
    ? await learnSources(learnKind, sources, email)
    : { learned: 0, failed: 0 };
  return { ok: true, ...counts, rspamdConfigured: learnEnabled };
}

/**
 * Permanently deletes every message in the Trash or Junk folder (resolved by
 * role, so a client can never empty an arbitrary folder). Returns the number
 * of messages removed, or null when the account has no such folder.
 */
export async function emptyFolderByRole(
  sid: string,
  email: string,
  role: 'trash' | 'junk',
): Promise<number | null> {
  const folder = await getFolderByRole(sid, email, role);
  if (!folder) return null;
  let removed = 0;
  await withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const mailbox = client.mailbox;
      removed = mailbox && typeof mailbox === 'object' ? mailbox.exists : 0;
      if (removed > 0) await client.messageDelete('1:*');
    } finally {
      lock.release();
    }
  });
  invalidateFolderCache(sid, email);
  return removed;
}

/** Searches messages by subject, sender, and recipient. */
export async function searchMessages(
  sid: string,
  email: string,
  folder: string,
  query: string,
  page: number,
  pageSize: number,
  filter: MessageListFilter,
  sort: MessageListSort,
): Promise<MessageListResponse> {
  const q = query.trim().toLowerCase();

  // When the folder is cached, search entirely in memory — no IMAP round-trip.
  // This is the common path after any page load and is effectively instant.
  const cached = readCache(sid, email, folder, 'all');
  if (cached) {
    const matched = cached.filter(
      (m) =>
        m.subject.toLowerCase().includes(q) ||
        m.from.some(
          (a) =>
            (a.name ?? '').toLowerCase().includes(q) ||
            a.address.toLowerCase().includes(q),
        ) ||
        m.to.some(
          (a) =>
            (a.name ?? '').toLowerCase().includes(q) ||
            a.address.toLowerCase().includes(q),
        ),
    );
    return pageMessages(folder, page, pageSize, applyMessageListOptions(matched, filter, sort));
  }

  // Cold cache: run a header-only IMAP SEARCH on the dedicated search
  // connection so the main connection stays free for other operations.
  return withSearchImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const found = await client.search(
        { or: [{ subject: query }, { from: query }, { to: query }] },
        { uid: true },
      );
      const uids = found || [];
      if (uids.length === 0) return { folder, total: 0, page, pageSize, messages: [] };

      // Cache may have been populated on the main connection while we waited.
      const nowCached = readCache(sid, email, folder, 'all');
      if (nowCached) {
        const uidSet = new Set(uids);
        const matched = nowCached.filter((m) => uidSet.has(m.uid));
        return pageMessages(folder, page, pageSize, applyMessageListOptions(matched, filter, sort));
      }

      const messages: MessageSummary[] = [];
      for await (const msg of client.fetch(uids, summaryFetchQuery, { uid: true })) {
        if (isMessageRow(msg)) messages.push(toSummary(msg));
      }
      return pageMessages(folder, page, pageSize, applyMessageListOptions(messages, filter, sort));
    } finally {
      lock.release();
    }
  });
}

/**
 * Returns every UID matching a folder + filter (and optional search query),
 * unpaginated, in the same order the list/search views would show. Used by the
 * "select every message" action so bulk operations can target the whole folder,
 * not just the current page. Reuses the paged list/search paths (and their
 * caches) with an unbounded page size so the result stays consistent with the UI.
 */
export async function listMessageUids(
  sid: string,
  email: string,
  folder: string,
  filter: MessageListFilter,
  query: string,
): Promise<number[]> {
  const ALL = Number.MAX_SAFE_INTEGER;
  const q = query.trim();
  const res = q
    ? await searchMessages(sid, email, folder, q, 1, ALL, filter, 'dateDesc')
    : await listMessages(sid, email, folder, 1, ALL, filter, 'dateDesc');
  return res.messages.map((m) => m.uid);
}

/** Search fields, in the order results are shown. */
export const SEARCH_GROUPS = ['subject', 'body', 'to', 'from'] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];

/** The quick groups, in the order a message matching several is assigned. */
const HEADER_GROUPS = ['subject', 'to', 'from'] as const;
type HeaderGroup = (typeof HEADER_GROUPS)[number];

/** Matches returned per group and page. */
export const SEARCH_PAGE_SIZE = 20;

/** One group's page of matches, newest first. `next` continues it; null at the end. */
export interface SearchGroupPage {
  messages: MessageSummary[];
  next: string | null;
}
export type GroupedSearch = Partial<Record<SearchGroup, SearchGroupPage>>;

/**
 * Puts each UID in the first header group whose search matched it, following
 * `order` (the folder's UIDs, newest first).
 */
export function assignSearchGroups(
  hits: Record<HeaderGroup, readonly number[]>,
  order: readonly number[],
): Record<HeaderGroup, number[]> {
  const sets = HEADER_GROUPS.map((group) => [group, new Set(hits[group])] as const);
  const out: Record<HeaderGroup, number[]> = { subject: [], to: [], from: [] };
  for (const uid of order) {
    const match = sets.find(([, uids]) => uids.has(uid));
    if (match) out[match[0]].push(uid);
  }
  return out;
}

/** Compact IMAP UID set ("1:3,7") for the given UIDs. */
export function toUidSet(uids: readonly number[]): string {
  const sorted = [...uids].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let last = start;
  if (start === undefined || last === undefined) return '';
  for (const uid of sorted.slice(1)) {
    if (uid !== last + 1) {
      ranges.push(start === last ? `${start}` : `${start}:${last}`);
      start = uid;
    }
    last = uid;
  }
  ranges.push(start === last ? `${start}` : `${start}:${last}`);
  return ranges.join(',');
}

function addressMatches(list: MailAddress[], q: string): boolean {
  return list.some(
    (a) => (a.name ?? '').toLowerCase().includes(q) || a.address.toLowerCase().includes(q),
  );
}

/** In-memory match of a cached summary against one header group. */
function summaryMatches(m: MessageSummary, group: HeaderGroup, q: string): boolean {
  if (group === 'subject') return m.subject.toLowerCase().includes(q);
  return addressMatches(group === 'to' ? m.to : m.from, q);
}

function newestFirst(messages: readonly MessageSummary[]): number[] {
  return [...messages].sort((a, b) => compareDate(b, a) || b.uid - a.uid).map((m) => m.uid);
}

/** Every UID of the selected folder, newest first by date (by UID if the server can't SORT). */
async function folderOrder(
  client: ImapFlow,
  sid: string,
  email: string,
  folder: string,
): Promise<number[]> {
  const known = readOrder(sid, email, folder, 'dateDesc');
  if (known) return known;
  const sorted = await serverSortedUids(client, 'dateDesc');
  if (sorted) {
    writeOrder(sid, email, folder, 'dateDesc', sorted);
    return sorted;
  }
  const cached = readCache(sid, email, folder, 'all');
  if (cached) return newestFirst(cached);
  const all = (await client.search({ all: true }, { uid: true })) || [];
  return all.sort((a, b) => b - a);
}

/** Summaries for `uids` in that order, from the cached listing where possible. */
export async function summariesFor(
  client: ImapFlow,
  sid: string,
  email: string,
  folder: string,
  uids: readonly number[],
): Promise<MessageSummary[]> {
  const wanted = new Set(uids);
  const byUid = new Map<number, MessageSummary>();
  for (const m of readCache(sid, email, folder, 'all') ?? []) {
    if (wanted.has(m.uid)) byUid.set(m.uid, m);
  }
  const missing = uids.filter((uid) => !byUid.has(uid));
  if (missing.length > 0) {
    for await (const msg of client.fetch(missing, summaryFetchQuery, { uid: true })) {
      if (isMessageRow(msg)) byUid.set(msg.uid, toSummary(msg));
    }
  }
  return orderedPage(uids, byUid);
}

async function searchHeaderGroups(
  sid: string,
  email: string,
  folder: string,
  q: string,
  groups: readonly HeaderGroup[],
  limit: number,
  cursor: string | undefined,
): Promise<GroupedSearch> {
  const start = cursor ? Number.parseInt(cursor, 10) : 0;
  // Earlier groups claim their matches first, so they are always searched too.
  const needed = HEADER_GROUPS.filter(
    (_group, i) => i <= Math.max(...groups.map((g) => HEADER_GROUPS.indexOf(g))),
  );
  const hits: Record<HeaderGroup, number[]> = { subject: [], to: [], from: [] };
  const result: GroupedSearch = {};
  const nextOf = (total: number) => (start + limit < total ? `${start + limit}` : null);

  const cached = readCache(sid, email, folder, 'all');
  if (cached) {
    const lower = q.toLowerCase();
    for (const group of needed) {
      hits[group] = cached.filter((m) => summaryMatches(m, group, lower)).map((m) => m.uid);
    }
    const assigned = assignSearchGroups(hits, newestFirst(cached));
    const byUid = new Map(cached.map((m) => [m.uid, m]));
    for (const group of groups) {
      result[group] = {
        messages: orderedPage(assigned[group].slice(start, start + limit), byUid),
        next: nextOf(assigned[group].length),
      };
    }
    return result;
  }

  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      for (const group of needed) {
        hits[group] = (await client.search({ [group]: q }, { uid: true })) || [];
      }
      if (needed.every((group) => hits[group].length === 0)) {
        for (const group of groups) result[group] = { messages: [], next: null };
        return result;
      }
      const assigned = assignSearchGroups(hits, await folderOrder(client, sid, email, folder));
      for (const group of groups) {
        const page = assigned[group].slice(start, start + limit);
        result[group] = {
          messages: await summariesFor(client, sid, email, folder, page),
          next: nextOf(assigned[group].length),
        };
      }
      return result;
    } finally {
      lock.release();
    }
  });
}

/** Stop scanning message bodies after this long; the client continues from `next`. */
const BODY_SCAN_BUDGET_MS = 8_000;
const BODY_SCAN_MIN = 25;
const BODY_SCAN_START = 200;
const BODY_SCAN_MAX = 2_000;

/**
 * Finds messages whose body matches, scanning the folder newest first in
 * slices. Without a full-text index the server reads every message it scans,
 * so one search over a large folder can outlast proxy and client timeouts.
 * Each call therefore stops at `limit` matches or when its time budget is
 * spent, possibly with fewer (or no) matches, and `next` resumes the scan.
 * Messages already found by a header group are left out.
 */
async function searchBodyGroup(
  sid: string,
  email: string,
  folder: string,
  q: string,
  limit: number,
  cursor: string | undefined,
): Promise<SearchGroupPage> {
  return withSearchImap(sid, email, async (client) => {
    const lock = await openMailbox(client, folder);
    try {
      const order = await folderOrder(client, sid, email, folder);
      // The cursor is "<position>.<last scanned uid>": the UID still finds the
      // place after mail arrived or was deleted, the position is the fallback.
      const [position, lastUid] = (cursor ?? '0').split('.').map(Number);
      const lastIndex = lastUid === undefined ? -1 : order.indexOf(lastUid);
      let next = lastIndex >= 0 ? lastIndex + 1 : (position ?? 0);

      const found: number[] = [];
      const deadline = Date.now() + BODY_SCAN_BUDGET_MS;
      let size = BODY_SCAN_START;
      while (next < order.length && found.length < limit) {
        const slice = order.slice(next, next + size);
        const startedAt = Date.now();
        const hits = new Set(
          (await client.search(
            {
              uid: toUidSet(slice),
              body: q,
              not: { or: HEADER_GROUPS.map((group) => ({ [group]: q })) },
            },
            { uid: true },
          )) || [],
        );
        for (const uid of slice) {
          if (found.length >= limit) break;
          if (hits.has(uid)) found.push(uid);
          next++;
        }
        const now = Date.now();
        if (now >= deadline) break;
        if (now - startedAt < 500) size = Math.min(size * 2, BODY_SCAN_MAX);
        else if (now - startedAt > 3_000) size = Math.max(size >> 1, BODY_SCAN_MIN);
      }

      return {
        messages: await summariesFor(client, sid, email, folder, found),
        next: next < order.length ? `${next}.${order[next - 1] ?? 0}` : null,
      };
    } finally {
      lock.release();
    }
  });
}

/**
 * Searches a folder for `query` in the given fields. Each field's matches come
 * back newest first, `limit` at a time, with a cursor for the following page;
 * a message appears in one group only. `cursor` applies to a single field.
 */
export async function searchMessagesGrouped(
  sid: string,
  email: string,
  folder: string,
  query: string,
  fields: readonly SearchGroup[] = SEARCH_GROUPS,
  { limit = SEARCH_PAGE_SIZE, cursor }: { limit?: number; cursor?: string | undefined } = {},
): Promise<GroupedSearch> {
  const q = query.trim();
  const headerFields = HEADER_GROUPS.filter((group) => fields.includes(group));
  const [headers, body] = await Promise.all([
    headerFields.length > 0
      ? searchHeaderGroups(sid, email, folder, q, headerFields, limit, cursor)
      : {},
    fields.includes('body') ? searchBodyGroup(sid, email, folder, q, limit, cursor) : undefined,
  ]);
  return body ? { ...headers, body } : headers;
}
