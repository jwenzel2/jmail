import { loadPgp } from './load';
import type { KeyInfo } from './types';

// Keyservers are asked by the browser itself (they allow it), so the jmail
// server never has to fetch an address a user typed in.

const TIMEOUT_MS = 15_000;
const MAX_ANSWER_LENGTH = 5_000_000;

const request = (url: string, init?: RequestInit) =>
  fetch(url, {
    ...init,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

export interface ServerAnswer {
  server: string;
  keys: KeyInfo[];
  /** Set when the server could not be asked. */
  error: string | null;
}

async function askServer(server: string, search: string): Promise<ServerAnswer> {
  try {
    const params = new URLSearchParams({ op: 'get', options: 'mr', search });
    const res = await request(`${server}/pks/lookup?${params.toString()}`);
    if (res.status === 404) return { server, keys: [], error: null };
    if (!res.ok) return { server, keys: [], error: `answered with an error (${res.status})` };
    const text = await res.text();
    if (text.length > MAX_ANSWER_LENGTH) return { server, keys: [], error: 'sent too much data' };
    if (!text.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')) {
      return { server, keys: [], error: null };
    }
    const pgp = await loadPgp();
    return { server, keys: await pgp.matchingKeys(text, search, server), error: null };
  } catch (err) {
    // A "not found" without the header that lets browsers read it (Ubuntu's
    // server does this) looks the same as a server that can't be reached.
    return {
      server,
      keys: [],
      error:
        err instanceof DOMException && err.name === 'TimeoutError'
          ? 'took too long to answer'
          : 'has no such key, or could not be reached',
    };
  }
}

/** Searches every server for an email address or a key ID ("0x…"). */
export function searchKeyservers(servers: string[], search: string): Promise<ServerAnswer[]> {
  return Promise.all(servers.map((server) => askServer(server, search.trim())));
}

/** Uploads a public key. Returns what the user should know or do next. */
export async function publishKey(server: string, armored: string, email: string): Promise<string> {
  if (new URL(server).hostname === 'keys.openpgp.org') {
    // This server publishes an address only after its owner confirms it.
    const post = async (path: string, body: unknown) => {
      const res = await request(`${server}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`The keyserver answered with an error (${res.status}).`);
      return (await res.json()) as { token?: string; status?: Record<string, string> };
    };
    const { token, status } = await post('/vks/v1/upload', { keytext: armored });
    if (status?.[email] === 'published') return 'Your key is already published there.';
    await post('/vks/v1/request-verify', { token, addresses: [email] });
    return `Uploaded. Open the confirmation email sent to ${email} to finish.`;
  }
  const res = await request(`${server}/pks/add`, {
    method: 'POST',
    body: new URLSearchParams({ keytext: armored }),
  });
  if (!res.ok) throw new Error(`The keyserver answered with an error (${res.status}).`);
  return 'Your key was uploaded.';
}
