import { ImapFlow, type MailboxLockObject } from 'imapflow';
import { config } from '../config.js';
import { getValidAccessToken } from '../services/tokens.js';

/**
 * Two per-session IMAP connection pools:
 *   pool       — for all interactive operations (list, fetch, actions)
 *   searchPool — exclusively for search queries
 *
 * Keeping them separate means a slow IMAP SEARCH never queues behind or
 * blocks pagination, message opens, or mutations on the main connection.
 * Each pool serializes its own operations via a per-entry mutex.
 */
interface Pooled {
  client: ImapFlow;
  email: string;
  mutex: Promise<unknown>;
  lastUsed: number;
  createdAt: number;
  /** Operations running or queued on this connection. */
  active: number;
  /** Replaced by a newer connection; closed once `active` reaches 0. */
  retired: boolean;
}

const pool = new Map<string, Pooled>();
const searchPool = new Map<string, Pooled>();
const IDLE_MS = 5 * 60 * 1000;
// A connection is authenticated once with the session's OAuth access token,
// which has a short TTL (~5 min). The IMAP server rejects commands on the
// connection once that credential goes stale, so proactively recycle a pooled
// connection before the token expires rather than reuse it indefinitely.
// (The push watcher recycles for the same reason — see mailWatcher.ts.)
const MAX_AGE_MS = 4 * 60 * 1000;
// A connection in use past this age gets its replacement opened in the
// background, so requests don't have to wait for a reconnect at MAX_AGE_MS.
const RENEW_AGE_MS = 3 * 60 * 1000;

// One INBOX IDLE watch per session, shared by all of its open tabs (each SSE
// stream subscribes). It reconnects with a fresh token before the old one
// expires, and after any failure, for as long as a tab is listening.
type InboxListener = (added: number) => void;

interface InboxWatch {
  email: string;
  listeners: Set<InboxListener>;
  client: ImapFlow | null;
  stopped: boolean;
  wake: (() => void) | null;
}

const inboxWatches = new Map<string, InboxWatch>();
const WATCH_RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000];

function stopInboxWatch(sid: string, watch: InboxWatch): void {
  watch.stopped = true;
  if (inboxWatches.get(sid) === watch) inboxWatches.delete(sid);
  try { watch.client?.close(); } catch { /* ignore */ }
  watch.wake?.();
}

// In-flight connection promises, keyed per pool then per session. A cold page
// load fires several IMAP-backed requests at once (folders + messages, plus
// search); without this they would each open a separate connection and all but
// the last would be orphaned (never pooled, never closed) until the server's
// idle timeout — accumulating until Dovecot's mail_max_userip_connections cap
// rejects every new AUTHENTICATE. Sharing one in-flight connect collapses the
// burst onto a single pooled connection.
const connecting = new WeakMap<Map<string, Pooled>, Map<string, Promise<Pooled>>>();

function inflightFor(poolMap: Map<string, Pooled>): Map<string, Promise<Pooled>> {
  let m = connecting.get(poolMap);
  if (!m) {
    m = new Map();
    connecting.set(poolMap, m);
  }
  return m;
}

function imapConfigured(): boolean {
  return Boolean(config.IMAP_HOST);
}

async function connect(email: string, accessToken: string): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: config.IMAP_HOST as string,
    port: config.IMAP_PORT,
    secure: config.IMAP_SECURE,
    auth: { user: email, accessToken },
    tls: { rejectUnauthorized: config.IMAP_TLS_REJECT_UNAUTHORIZED },
    logger: false,
  });
  // Absorb connection-level errors so they don't become uncaught EventEmitter
  // errors; connect() / the pending operation still rejects with the cause.
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

/** Stops giving `entry` new work, but lets what it's already doing (a slow search) finish. */
function retire(entry: Pooled): void {
  entry.retired = true;
  if (entry.active === 0 || !entry.client.usable) {
    try { entry.client.close(); } catch { /* ignore */ }
  }
}

/**
 * Opens the session's connection and makes it the pooled one, retiring any it
 * replaces. A concurrent burst of cold requests for a session shares one
 * connect, instead of each opening (and orphaning) its own.
 */
function openPooled(poolMap: Map<string, Pooled>, sid: string, email: string): Promise<Pooled> {
  const inflightMap = inflightFor(poolMap);
  const inflight = inflightMap.get(sid);
  if (inflight) return inflight;

  const opening = (async () => {
    const token = await getValidAccessToken(sid);
    if (!token) throw new Error('no_access_token');
    const client = await connect(email, token);
    const now = Date.now();
    const entry: Pooled = {
      client,
      email,
      mutex: Promise.resolve(),
      lastUsed: now,
      createdAt: now,
      active: 0,
      retired: false,
    };
    const forget = () => {
      if (poolMap.get(sid)?.client === client) poolMap.delete(sid);
    };
    client.on('close', forget);
    client.on('error', forget);
    const replaced = poolMap.get(sid);
    poolMap.set(sid, entry);
    if (replaced) retire(replaced);
    return entry;
  })().finally(() => {
    inflightMap.delete(sid);
  });
  inflightMap.set(sid, opening);
  return opening;
}

async function acquire(
  poolMap: Map<string, Pooled>,
  sid: string,
  email: string,
): Promise<{ entry: Pooled; reused: boolean }> {
  const existing = poolMap.get(sid);
  const age = existing ? Date.now() - existing.createdAt : 0;
  if (existing && existing.client.usable && age < MAX_AGE_MS) {
    existing.lastUsed = Date.now();
    // If this fails, the request that finds the connection too old reports it.
    if (age > RENEW_AGE_MS) openPooled(poolMap, sid, email).catch(() => undefined);
    return { entry: existing, reused: true };
  }
  if (existing) {
    poolMap.delete(sid);
    retire(existing);
  }
  if (!imapConfigured()) throw new Error('imap_not_configured');
  return { entry: await openPooled(poolMap, sid, email), reused: false };
}

async function withPool<T>(
  poolMap: Map<string, Pooled>,
  sid: string,
  email: string,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const { entry, reused } = await acquire(poolMap, sid, email);
    entry.active++;
    const run = entry.mutex.then(() => {
      entry.lastUsed = Date.now();
      return fn(entry.client);
    });
    entry.mutex = run.then(() => undefined, () => undefined);
    try {
      return await run;
    } catch (err) {
      // A reused pooled connection can be silently dead — server idle-timeout,
      // dropped socket, or an expired OAuth credential the IMAP server now
      // rejects ("Command failed"). The command never completed, so discard the
      // connection and retry once on a fresh one (which re-authenticates with a
      // freshly-refreshed token). A freshly-created connection failing is a real
      // error, so never retry that.
      if (poolMap.get(sid)?.client === entry.client) {
        try { entry.client.close(); } catch { /* ignore */ }
        poolMap.delete(sid);
      }
      if (reused && attempt === 0) continue;
      throw err;
    } finally {
      entry.active--;
      entry.lastUsed = Date.now();
      if (entry.retired && entry.active === 0) {
        try { entry.client.close(); } catch { /* ignore */ }
      }
    }
  }
}

/**
 * Locks and selects `path`, making sure the connection's view of it is current.
 *
 * A pooled connection that already has the mailbox selected only learns about
 * other sessions' changes at its next command: Dovecot reports new mail and
 * flag changes at the end of a command, so a FETCH run first misses mail that
 * just arrived (and a UID FETCH for it finds nothing), and yields the pending
 * flag notices as extra rows with no UID. A NOOP first brings the view up to
 * date. A fresh SELECT is current already, so it skips the round trip.
 */
export async function openMailbox(client: ImapFlow, path: string): Promise<MailboxLockObject> {
  const before = client.mailbox;
  const lock = await client.getMailboxLock(path);
  if (before && client.mailbox === before) {
    try {
      await client.noop();
    } catch (err) {
      lock.release();
      throw err;
    }
  }
  return lock;
}

/** Runs fn with the main IMAP connection for the session (serialized). */
export function withImap<T>(
  sid: string,
  email: string,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  return withPool(pool, sid, email, fn);
}

/** Runs fn with the dedicated search IMAP connection for the session. */
export function withSearchImap<T>(
  sid: string,
  email: string,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  return withPool(searchPool, sid, email, fn);
}

/**
 * Calls `listener` whenever the session's INBOX changes, with the number of
 * messages that arrived (0 for other changes, such as an expunge). All of a
 * session's tabs share one IDLE connection. Returns an unsubscribe function;
 * the connection closes when the last listener leaves.
 */
export function watchInbox(sid: string, email: string, listener: InboxListener): () => void {
  let watch = inboxWatches.get(sid);
  if (!watch) {
    watch = { email, listeners: new Set(), client: null, stopped: false, wake: null };
    inboxWatches.set(sid, watch);
    void runInboxWatch(sid, watch);
  }
  watch.listeners.add(listener);
  const current = watch;
  return () => {
    current.listeners.delete(listener);
    if (current.listeners.size === 0) stopInboxWatch(sid, current);
  };
}

async function runInboxWatch(sid: string, watch: InboxWatch): Promise<void> {
  const notify = (added: number) => {
    for (const listener of [...watch.listeners]) {
      try { listener(added); } catch { /* a closed stream */ }
    }
  };
  // UIDNEXT seen last; new mail gets UIDs from it, so the gap after a
  // reconnect is the number of messages that arrived in between.
  let lastUidNext: number | null = null;
  let failures = 0;

  while (!watch.stopped) {
    let client: ImapFlow | null = null;
    let recycle: NodeJS.Timeout | undefined;
    try {
      if (!imapConfigured()) return;
      const token = await getValidAccessToken(sid);
      if (!token) return; // session ended
      client = await connect(watch.email, token);
      if (watch.stopped) return;
      watch.client = client;

      const lock = await client.getMailboxLock('INBOX');
      const uidNext = client.mailbox ? client.mailbox.uidNext : 0;
      lock.release();
      if (lastUidNext !== null && uidNext > lastUidNext) notify(uidNext - lastUidNext);
      lastUidNext = uidNext;
      failures = 0;

      client.on('exists', ({ count, prevCount }: { count: number; prevCount: number }) => {
        const added = Math.max(0, count - prevCount);
        // EXISTS doesn't refresh the mailbox's UIDNEXT; arrivals take the next UIDs.
        if (lastUidNext !== null) lastUidNext += added;
        if (!watch.stopped) notify(added);
      });

      // Reconnect with a fresh token before this one goes stale.
      const active = client;
      recycle = setTimeout(() => {
        try { active.close(); } catch { /* ignore */ }
      }, MAX_AGE_MS);
      recycle.unref();

      while (!watch.stopped && client.usable) {
        await client.idle();
      }
    } catch {
      failures++;
    } finally {
      clearTimeout(recycle);
      if (watch.client === client) watch.client = null;
      try { client?.close(); } catch { /* ignore */ }
    }

    if (watch.stopped) return;
    // A recycle reconnects almost at once; failures back off. The floor keeps
    // a connection that closes straight after login from spinning.
    const delay =
      failures === 0 ? 1_000 : (WATCH_RETRY_MS[failures - 1] ?? WATCH_RETRY_MS.at(-1) ?? 60_000);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, delay);
      timer.unref();
      watch.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    watch.wake = null;
  }
}

/** Closes both IMAP connections for a session (e.g. on logout). */
export async function closeImap(sid: string): Promise<void> {
  const watch = inboxWatches.get(sid);
  if (watch) stopInboxWatch(sid, watch);
  for (const poolMap of [pool, searchPool]) {
    const entry = poolMap.get(sid);
    if (!entry) continue;
    poolMap.delete(sid);
    try {
      await entry.client.logout();
    } catch {
      entry.client.close();
    }
  }
}

const sweeper = setInterval(() => {
  const now = Date.now();
  for (const poolMap of [pool, searchPool]) {
    for (const [sid, entry] of poolMap) {
      if (entry.active === 0 && now - entry.lastUsed > IDLE_MS) {
        poolMap.delete(sid);
        try { entry.client.close(); } catch { /* ignore */ }
      }
    }
  }
}, 60 * 1000);
sweeper.unref();
