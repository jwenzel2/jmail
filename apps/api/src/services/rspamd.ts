import type { RspamdStatus } from '@jmail/shared';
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
  revision?: unknown;
}

interface StatResponse {
  version?: unknown;
  scanned?: unknown;
  learned?: unknown;
  statfiles?: unknown;
}

const count = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;

/** Sums the learn count (`revision`) of Bayes statfiles whose symbol matches. */
function learnedFor(statfiles: StatFile[], pattern: RegExp): number | null {
  const matching = statfiles.filter(
    (s) => typeof s.symbol === 'string' && pattern.test(s.symbol),
  );
  if (matching.length === 0) return null;
  return matching.reduce((sum, s) => sum + (count(s.revision) ?? 0), 0);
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
  };
  if (!empty.configured) return empty;

  try {
    const res = await fetch(endpoint('/stat'), {
      headers: authHeaders(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return { ...empty, error: `HTTP ${res.status}: ${await errorDetail(res)}` };
    const body = (await res.json()) as StatResponse;
    const statfiles = Array.isArray(body.statfiles) ? (body.statfiles as StatFile[]) : [];
    return {
      ...empty,
      reachable: true,
      version: typeof body.version === 'string' ? body.version : null,
      scanned: count(body.scanned),
      learned: count(body.learned),
      learnedSpam: learnedFor(statfiles, /SPAM/i),
      learnedHam: learnedFor(statfiles, /HAM/i),
    };
  } catch (err) {
    return { ...empty, error: (err as Error).message };
  }
}
