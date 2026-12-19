import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config.js';
import { pool } from '../db.js';
import { openMailbox, watchInbox, withImap } from '../mail/imapPool.js';
import { invalidateFolderCache } from '../mail/messages.js';
import { getValidAccessToken } from '../services/tokens.js';
import { isPushConfigured } from './fcm.js';
import { notifyNewMail } from './notifications.js';

/**
 * Always-on new-mail watcher for mobile push.
 *
 * For every user with a notification-enabled device, subscribes to the shared
 * INBOX IDLE watch of that user's most recent session (see watchInbox in
 * mail/imapPool.ts, which reconnects with a fresh OAuth token every few
 * minutes, backs off on errors and reports mail that arrived while it was
 * reconnecting). New messages are then fetched over the session's pooled IMAP
 * connection and pushed through FCM, whether or not a web tab is open.
 *
 * Entirely inert unless push is configured (FCM key present) and IMAP_HOST is
 * set, so it has no effect on a backend without Firebase set up.
 */

interface Watcher {
  sid: string;
  email: string;
  /** Highest INBOX UID already pushed (or present when the watch started). */
  lastUid: number;
  unsubscribe: () => void;
  processing: boolean;
  pending: boolean;
  stopped: boolean;
}

export interface WatcherStatus {
  active: boolean;
  lastError: string | null;
  lastErrorAt: string | null;
}

const watchers = new Map<string, Watcher>();
const starting = new Set<string>();
const lastErrors = new Map<string, { message: string; at: Date }>();
let refreshTimer: ReturnType<typeof setInterval> | undefined;
let log: FastifyBaseLogger | undefined;

// Re-scan the device/session tables for new or departed users, and recover any
// watchers whose session ended or whose subscription was dropped.
const REFRESH_MS = 5 * 60 * 1000;

function recordError(userId: string, message: string, err?: unknown): void {
  lastErrors.set(userId, { message, at: new Date() });
  log?.warn({ userId, err: err instanceof Error ? err.message : err }, `[push] ${message}`);
}

/** UIDs above `lastUid`, in order. IMAP `N:*` also returns the last message when N exceeds it. */
export function newUidsAfter(uids: number[], lastUid: number): number[] {
  return [...new Set(uids.filter((uid) => uid > lastUid))].sort((a, b) => a - b);
}

async function findSession(userId: string): Promise<{ sid: string; email: string } | null> {
  const { rows } = await pool.query<{ sid: string; email: string }>(
    `select s.sid, u.email
       from sessions s
       join users u on u.id = s.user_id
       join oauth_tokens o on o.sid = s.sid
      where s.user_id = $1 and s.expires_at > now()
      order by o.updated_at desc
      limit 1`,
    [userId],
  );
  return rows[0] ?? null;
}

async function currentMaxUid(sid: string, email: string): Promise<number> {
  return withImap(sid, email, async (client) => {
    const lock = await openMailbox(client, 'INBOX');
    try {
      const uidNext = client.mailbox ? client.mailbox.uidNext : 1;
      return Math.max(0, uidNext - 1);
    } finally {
      lock.release();
    }
  });
}

async function drain(userId: string, watcher: Watcher): Promise<void> {
  if (watcher.processing) {
    watcher.pending = true;
    return;
  }
  watcher.processing = true;
  try {
    do {
      watcher.pending = false;
      const found = await withImap(watcher.sid, watcher.email, async (client) => {
        const lock = await openMailbox(client, 'INBOX');
        try {
          const rows: Array<{ uid: number; sender: string; subject: string; messageId: string }> =
            [];
          for await (const msg of client.fetch(
            `${watcher.lastUid + 1}:*`,
            { uid: true, envelope: true },
            { uid: true },
          )) {
            if (!msg.uid || msg.uid <= watcher.lastUid) continue;
            const from = msg.envelope?.from?.[0];
            rows.push({
              uid: msg.uid,
              sender: from?.name || from?.address || 'New mail',
              subject: msg.envelope?.subject || '(no subject)',
              messageId: msg.envelope?.messageId || String(msg.uid),
            });
          }
          return rows;
        } finally {
          lock.release();
        }
      });
      const fresh = newUidsAfter(
        found.map((r) => r.uid),
        watcher.lastUid,
      );
      for (const uid of fresh) {
        const row = found.find((r) => r.uid === uid)!;
        watcher.lastUid = uid;
        await notifyNewMail(userId, {
          sender: row.sender,
          subject: row.subject,
          messageId: row.messageId,
          folder: 'INBOX',
          uid,
        });
      }
      if (fresh.length > 0) lastErrors.delete(userId);
    } while (watcher.pending && !watcher.stopped);
  } catch (err) {
    recordError(userId, 'fetching new mail failed', err);
  } finally {
    watcher.processing = false;
  }
}

function stopWatcher(userId: string): void {
  const watcher = watchers.get(userId);
  if (!watcher) return;
  watcher.stopped = true;
  watchers.delete(userId);
  watcher.unsubscribe();
}

async function startUserWatch(userId: string): Promise<void> {
  if (watchers.has(userId) || starting.has(userId) || !config.IMAP_HOST) return;
  starting.add(userId);
  try {
    const session = await findSession(userId);
    if (!session) {
      recordError(userId, 'no live web/mobile session to watch mail with; sign in again');
      return;
    }
    try {
      await getValidAccessToken(session.sid);
    } catch (err) {
      recordError(userId, 'could not refresh the session OAuth token; sign in again', err);
      return;
    }

    let lastUid: number;
    try {
      // Baseline: only notify for messages that arrive after the watch starts.
      lastUid = await currentMaxUid(session.sid, session.email);
    } catch (err) {
      recordError(userId, 'could not open INBOX over IMAP', err);
      return;
    }

    const watcher: Watcher = {
      sid: session.sid,
      email: session.email,
      lastUid,
      unsubscribe: () => undefined,
      processing: false,
      pending: false,
      stopped: false,
    };
    watcher.unsubscribe = watchInbox(session.sid, session.email, (added) => {
      if (added > 0 && !watcher.stopped) {
        // The phone has no event stream to bust the listing cache the way a web
        // tab does, so do it here: the app's next refresh then shows the mail.
        invalidateFolderCache(watcher.sid, watcher.email);
        void drain(userId, watcher);
      }
    });
    watchers.set(userId, watcher);
    lastErrors.delete(userId);
    log?.info({ userId }, '[push] watching INBOX for mobile push');
  } finally {
    starting.delete(userId);
  }
}

async function refreshWatchers(): Promise<void> {
  if (!isPushConfigured() || !config.IMAP_HOST) return;

  let userIds: string[];
  try {
    const { rows } = await pool.query<{ userId: string }>(
      `select distinct user_id as "userId"
         from mobile_devices
        where notifications_enabled = true`,
    );
    userIds = rows.map((r) => r.userId);
  } catch (err) {
    log?.warn({ err }, '[push] could not list mobile devices');
    return;
  }

  const wanted = new Set(userIds);
  for (const userId of [...watchers.keys()]) {
    if (!wanted.has(userId)) stopWatcher(userId);
  }
  for (const userId of userIds) {
    const watcher = watchers.get(userId);
    if (watcher) {
      // Move to the newest session if the watched one ended or was replaced
      // (logout closes its shared IDLE watch).
      const session = await findSession(userId).catch(() => null);
      if (session?.sid === watcher.sid) {
        // Re-subscribe to revive a watch closed by closeImap(). Subscribe
        // before unsubscribing so a live shared watch keeps its connection.
        const previous = watcher.unsubscribe;
        watcher.unsubscribe = watchInbox(watcher.sid, watcher.email, (added) => {
          if (added > 0 && !watcher.stopped) {
            // The phone has no event stream to bust the listing cache the way a web
            // tab does, so do it here: the app's next refresh then shows the mail.
            invalidateFolderCache(watcher.sid, watcher.email);
            void drain(userId, watcher);
          }
        });
        previous();
        // Catch anything missed while the subscription was down.
        void drain(userId, watcher);
        continue;
      }
      stopWatcher(userId);
    }
    await startUserWatch(userId);
  }
}

/** Starts the watcher manager. Safe to call once at boot. */
export function startMailWatchers(logger?: FastifyBaseLogger): void {
  if (refreshTimer) return;
  log = logger;
  if (!isPushConfigured()) {
    log?.warn(
      '[push] FCM not configured (FCM_PROJECT_ID / FCM_SERVICE_ACCOUNT_FILE); mobile mail push disabled',
    );
    return;
  }
  if (!config.IMAP_HOST) {
    log?.warn('[push] IMAP_HOST not set; mobile mail push disabled');
    return;
  }
  log?.info('[push] starting mobile mail watchers');
  void refreshWatchers();
  refreshTimer = setInterval(() => void refreshWatchers(), REFRESH_MS);
  refreshTimer.unref?.();
}

/** Called when a device registers/unregisters so watchers update promptly. */
export function onDevicesChanged(): void {
  if (!refreshTimer) return;
  void refreshWatchers();
}

/** Diagnostic state of a user's watcher, for the mobile push-status endpoint. */
export function watcherStatus(userId: string): WatcherStatus {
  const error = lastErrors.get(userId);
  return {
    active: watchers.has(userId),
    lastError: error?.message ?? null,
    lastErrorAt: error?.at.toISOString() ?? null,
  };
}

/** Stops all watchers (graceful shutdown). */
export function stopMailWatchers(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = undefined;
  }
  for (const userId of [...watchers.keys()]) stopWatcher(userId);
}
