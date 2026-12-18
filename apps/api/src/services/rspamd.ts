import {
  RSPAMD_ACTIONS,
  type RspamdAction,
  type RspamdCounters,
  type RspamdGraphType,
  type RspamdHistory,
  type RspamdHistoryRow,
  type RspamdRejectedPage,
  type RspamdStatus,
  type RspamdThroughput,
} from '@jmail/shared';
import { config } from '../config.js';

/**
 * Minimal client for the Rspamd controller HTTP API (worker-controller, port
 * 11334 by default). See https://rspamd.com/doc/developers/protocol.html.
 *
 * Learning needs the controller's `enable_password` (or a `secure_ip` entry
 * for the API host); `/stat` works with either password.
 */

const REQUEST_TIMEOUT_MS = 30_000;

export type LearnClass = 'spam' | 'ham';

export type LearnOutcome = 'learned' | 'already_learned';

export class RspamdError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'RspamdError';
  }
}

export function isRspamdConfigured(): boolean {
  return Boolean(config.RSPAMD_CONTROLLER_URL);
}

function endpoint(path: string): string {
  return `${(config.RSPAMD_CONTROLLER_URL ?? '').replace(/\/+$/, '')}${path}`;
}

function authHeaders(): Record<string, string> {
  return config.RSPAMD_PASSWORD ? { Password: config.RSPAMD_PASSWORD } : {};
}

async function errorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  } catch {
    /* not JSON */
  }
  return text.trim().slice(0, 300) || res.statusText;
}

/**
 * Submits one raw RFC 5322 message to `/learnspam` or `/learnham`.
 *
 * `recipient` is sent as `Deliver-To`, which Rspamd uses as the user key when
 * the Bayes classifier has `per_user` enabled (it is ignored otherwise).
 * Rspamd answers 208 when the message was already learned as this class; that
 * is treated as success. Learning a message previously learned as the other
 * class makes Rspamd relearn it, so "not spam" after "spam" corrects itself.
 */
export async function learn(
  kind: LearnClass,
  message: Buffer,
  recipient: string,
): Promise<LearnOutcome> {
  if (!isRspamdConfigured()) throw new RspamdError('Rspamd controller is not configured');

  let res: Response;
  try {
    res = await fetch(endpoint(kind === 'spam' ? '/learnspam' : '/learnham'), {
      method: 'POST',
      headers: {
        ...authHeaders(),
        'Content-Type': 'message/rfc822',
        'Deliver-To': recipient,
      },
      body: message,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new RspamdError(`Rspamd controller unreachable: ${(err as Error).message}`);
  }

  if (res.status === 208) {
    await res.body?.cancel();
    return 'already_learned';
  }
  if (!res.ok) {
    throw new RspamdError(`learn${kind} failed: ${await errorDetail(res)}`, res.status);
  }
  await res.body?.cancel();
  return 'learned';
}

interface StatFile {
  symbol?: unknown;
  type?: unknown;
  revision?: unknown;
  users?: unknown;
}

interface StatResponse {
  version?: unknown;
  uptime?: unknown;
  scanned?: unknown;
  learned?: unknown;
  spam_count?: unknown;
  ham_count?: unknown;
  connections?: unknown;
  control_connections?: unknown;
  actions?: unknown;
  scan_times?: unknown;
  statfiles?: unknown;
}

const count = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/** Sums the learn count (`revision`) of Bayes statfiles whose symbol matches. */
function learnedFor(statfiles: StatFile[], pattern: RegExp): number | null {
  const matching = statfiles.filter((s) => typeof s.symbol === 'string' && pattern.test(s.symbol));
  if (matching.length === 0) return null;
  return matching.reduce((sum, s) => sum + (count(s.revision) ?? 0), 0);
}

type ControllerResult = { configured: boolean; reachable: boolean; error: string | null };

/**
 * GETs a read-only controller endpoint (the read-only `password` suffices).
 * Never throws: failures come back as `{ result: { reachable: false, error } }`.
 */
async function controllerGet(path: string): Promise<{ result: ControllerResult; body: unknown }> {
  const result: ControllerResult = {
    configured: isRspamdConfigured(),
    reachable: false,
    error: null,
  };
  if (!result.configured) return { result, body: null };
  try {
    const res = await fetch(endpoint(path), {
      headers: authHeaders(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      return {
        result: { ...result, error: `HTTP ${res.status}: ${await errorDetail(res)}` },
        body: null,
      };
    }
    const body: unknown = await res.json();
    if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
      return { result: { ...result, error: body.error }, body: null };
    }
    return { result: { ...result, reachable: true }, body };
  } catch (err) {
    return { result: { ...result, error: (err as Error).message }, body: null };
  }
}

function parseActions(v: unknown): Record<RspamdAction, number> | null {
  if (!v || typeof v !== 'object') return null;
  const source = v as Record<string, unknown>;
  return Object.fromEntries(
    RSPAMD_ACTIONS.map((action) => [action, count(source[action]) ?? 0]),
  ) as Record<RspamdAction, number>;
}

/** Reads controller statistics; never throws (errors are reported in the result). */
export async function getStatus(): Promise<RspamdStatus> {
  const empty: RspamdStatus = {
    configured: isRspamdConfigured(),
    reachable: false,
    error: null,
    version: null,
    scanned: null,
    learned: null,
    learnedSpam: null,
    learnedHam: null,
    uptime: null,
    spamCount: null,
    hamCount: null,
    connections: null,
    controlConnections: null,
    actions: null,
    avgScanTimeMs: null,
    statfiles: [],
  };
  const { result, body: raw } = await controllerGet('/stat');
  if (!result.reachable || !raw || typeof raw !== 'object') return { ...empty, ...result };
  const body = raw as StatResponse;
  const statfiles = Array.isArray(body.statfiles) ? (body.statfiles as StatFile[]) : [];
  const scanTimes = Array.isArray(body.scan_times)
    ? body.scan_times.filter((t): t is number => typeof t === 'number' && t >= 0)
    : [];
  return {
    ...empty,
    ...result,
    version: typeof body.version === 'string' ? body.version : null,
    scanned: count(body.scanned),
    learned: count(body.learned),
    learnedSpam: learnedFor(statfiles, /SPAM/i),
    learnedHam: learnedFor(statfiles, /HAM/i),
    uptime: count(body.uptime),
    spamCount: count(body.spam_count),
    hamCount: count(body.ham_count),
    connections: count(body.connections),
    controlConnections: count(body.control_connections),
    actions: parseActions(body.actions),
    avgScanTimeMs: scanTimes.length
      ? (scanTimes.reduce((a, b) => a + b, 0) / scanTimes.length) * 1000
      : null,
    statfiles: statfiles
      .filter((f) => typeof f.symbol === 'string')
      .map((f) => ({
        symbol: f.symbol as string,
        type: str(f.type),
        learned: count(f.revision),
        users: count(f.users),
      })),
  };
}

/**
 * Message rate per action from `/graph`. The controller returns one series
 * per action, in RSPAMD_ACTIONS order, of `{x: unix seconds, y: msg/s|null}`
 * points sharing the same x values; rates are converted to messages/minute.
 */
export async function getThroughput(type: RspamdGraphType): Promise<RspamdThroughput> {
  const { result, body } = await controllerGet(`/graph?type=${type}`);
  if (!result.reachable || !Array.isArray(body)) return { ...result, type, points: [] };
  const series = body as unknown[];
  const byTime = new Map<number, Record<RspamdAction, number | null>>();
  RSPAMD_ACTIONS.forEach((action, index) => {
    const points = series[index];
    if (!Array.isArray(points)) return;
    for (const point of points as { x?: unknown; y?: unknown }[]) {
      const x = num(point?.x);
      if (x === null) continue;
      const t = x * 1000;
      let rates = byTime.get(t);
      if (!rates) {
        rates = Object.fromEntries(RSPAMD_ACTIONS.map((a) => [a, null])) as Record<
          RspamdAction,
          number | null
        >;
        byTime.set(t, rates);
      }
      const y = num(point.y);
      rates[action] = y === null || y < 0 ? null : y * 60;
    }
  });
  return {
    ...result,
    type,
    points: [...byTime.entries()].sort(([a], [b]) => a - b).map(([t, rates]) => ({ t, rates })),
  };
}

/** The symbols that fired most often since Rspamd started, from `/counters`. */
export async function getCounters(limit = 25): Promise<RspamdCounters> {
  const { result, body } = await controllerGet('/counters');
  if (!result.reachable || !Array.isArray(body)) return { ...result, symbols: [] };
  const symbols = (body as Record<string, unknown>[])
    .map((c) => ({
      symbol: str(c.symbol),
      weight: num(c.weight) ?? 0,
      hits: count(c.hits) ?? 0,
      timeMs: num(c.time),
    }))
    .filter((c): c is RspamdCounters['symbols'][number] & { symbol: string } =>
      Boolean(c.symbol && c.hits > 0),
    )
    .sort((a, b) => b.hits - a.hits || a.symbol.localeCompare(b.symbol))
    .slice(0, limit);
  return { ...result, symbols };
}

function addresses(v: unknown): string[] {
  if (typeof v === 'string') return v ? [v] : [];
  if (!Array.isArray(v)) return [];
  return v.flatMap((a) =>
    typeof a === 'string' ? [a] : a && typeof a === 'object' && 'addr' in a ? [String(a.addr)] : [],
  );
}

/** Normalizes one history row (legacy array format or `version: 2` rows). */
function historyRow(row: Record<string, unknown>): RspamdHistoryRow | null {
  const unix = num(row.unix_time);
  const action = str(row.action);
  if (unix === null || !action) return null;
  const symbols =
    row.symbols && typeof row.symbols === 'object'
      ? Object.entries(row.symbols as Record<string, { score?: unknown }>)
          .map(([name, sym]) => ({ name, score: num(sym?.score) ?? 0 }))
          .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
          .map((sym) => sym.name)
      : [];
  const sender = str(row.sender_mime) ?? str(row.sender_smtp) ?? null;
  const rcpt = addresses(row.rcpt_mime);
  const scanTime = num(row.scan_time);
  const messageId = str(row['message-id']) ?? str(row.id);
  return {
    time: new Date(unix * 1000).toISOString(),
    messageId: messageId === 'undef' ? null : messageId,
    ip: str(row.ip) === 'unknown' ? null : str(row.ip),
    sender,
    recipients: rcpt.length ? rcpt : addresses(row.rcpt_smtp),
    subject: str(row.subject),
    user: str(row.user),
    action,
    score: num(row.score),
    requiredScore: num(row.required_score),
    size: count(row.size),
    scanTimeMs: scanTime === null ? null : scanTime * 1000,
    symbols,
  };
}

/** Fetches history rows `0..to`, normalized and newest first. */
async function historyRows(
  to: number,
): Promise<{ result: ControllerResult; rows: RspamdHistoryRow[] }> {
  const { result, body } = await controllerGet(`/history?from=0&to=${to}`);
  if (!result.reachable) return { result, rows: [] };
  const raw = Array.isArray(body)
    ? body
    : body && typeof body === 'object' && Array.isArray((body as { rows?: unknown }).rows)
      ? (body as { rows: unknown[] }).rows
      : [];
  const rows = (raw as unknown[])
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object')
    .map(historyRow)
    .filter((r): r is RspamdHistoryRow => r !== null)
    .sort((a, b) => b.time.localeCompare(a.time));
  return { result, rows };
}

/** Recently scanned messages, newest first, from `/history`. */
export async function getHistory(limit = 50): Promise<RspamdHistory> {
  const { result, rows } = await historyRows(limit - 1);
  // Some controller versions ignore from/to and return everything.
  return { ...result, rows: rows.slice(0, limit) };
}

/**
 * How many history rows to scan for rejects. Rspamd keeps a bounded ring
 * buffer (200 rows by default, `nrows` in history_redis); this only caps a
 * very large one.
 */
const REJECTED_SCAN_ROWS = 10_000;

/** One page of rejected messages (action `reject`), newest first. */
export async function getRejected(page = 1, pageSize = 50): Promise<RspamdRejectedPage> {
  const { result, rows } = await historyRows(REJECTED_SCAN_ROWS - 1);
  const rejected = rows.filter((r) => r.action === 'reject');
  const total = rejected.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pageCount);
  const start = (current - 1) * pageSize;
  return {
    ...result,
    rows: rejected.slice(start, start + pageSize),
    total,
    page: current,
    pageSize,
    pageCount,
  };
}
