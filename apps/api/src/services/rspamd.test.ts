import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStatus, learn, RspamdError } from './rspamd.js';

// vi.mock is hoisted above the imports, so rspamd.ts sees this config.
vi.mock('../config.js', () => ({
  config: { RSPAMD_CONTROLLER_URL: 'http://rspamd.test:11334/', RSPAMD_PASSWORD: 'secret' },
}));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('rspamd learn', () => {
  it('posts the raw message to /learnspam with password and Deliver-To', async () => {
    fetchMock.mockResolvedValue(new Response('{"success":true}', { status: 200 }));
    const raw = Buffer.from('Subject: hi\r\n\r\nbody');

    await expect(learn('spam', raw, 'user@example.com')).resolves.toBe('learned');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://rspamd.test:11334/learnspam');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ Password: 'secret', 'Deliver-To': 'user@example.com' });
    expect(init?.body).toBe(raw);
  });

  it('uses /learnham for ham', async () => {
    fetchMock.mockResolvedValue(new Response('{"success":true}', { status: 200 }));
    await learn('ham', Buffer.from('x'), 'user@example.com');
    expect(fetchMock.mock.calls[0]![0]).toBe('http://rspamd.test:11334/learnham');
  });

  it('treats 208 (already learned) as success', async () => {
    fetchMock.mockResolvedValue(
      new Response('{"error":"<id> has been already learned as spam, ignore it"}', {
        status: 208,
      }),
    );
    await expect(learn('spam', Buffer.from('x'), 'u@example.com')).resolves.toBe(
      'already_learned',
    );
  });

  it('surfaces the controller error message on failure', async () => {
    fetchMock.mockResolvedValue(new Response('{"error":"Unauthorized"}', { status: 403 }));
    const err = await learn('spam', Buffer.from('x'), 'u@example.com').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RspamdError);
    expect((err as RspamdError).status).toBe(403);
    expect((err as Error).message).toContain('Unauthorized');
  });

  it('wraps network failures', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await expect(learn('spam', Buffer.from('x'), 'u@example.com')).rejects.toBeInstanceOf(
      RspamdError,
    );
  });
});

describe('rspamd status', () => {
  it('summarizes /stat including Bayes learn counts', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        version: '3.10.0',
        scanned: 1200,
        learned: 340,
        statfiles: [
          { symbol: 'BAYES_SPAM', revision: 210 },
          { symbol: 'BAYES_HAM', revision: 130 },
        ],
      }),
    );
    await expect(getStatus()).resolves.toEqual({
      configured: true,
      reachable: true,
      error: null,
      version: '3.10.0',
      scanned: 1200,
      learned: 340,
      learnedSpam: 210,
      learnedHam: 130,
    });
  });

  it('reports an unreachable controller without throwing', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const status = await getStatus();
    expect(status.reachable).toBe(false);
    expect(status.error).toContain('fetch failed');
  });
});
