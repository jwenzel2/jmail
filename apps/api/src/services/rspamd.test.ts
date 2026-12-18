import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  getCounters,
  getHistory,
  getRejected,
  getStatus,
  getThroughput,
  learn,
  RspamdError,
} from './rspamd.js';

// Captured from a real Rspamd 4.3 controller (example data only).
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/rspamd/${name}`, import.meta.url), 'utf8'));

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
    await expect(learn('spam', Buffer.from('x'), 'u@example.com')).resolves.toBe('already_learned');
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
    await expect(getStatus()).resolves.toMatchObject({
      configured: true,
      reachable: true,
      error: null,
      version: '3.10.0',
      scanned: 1200,
      learned: 340,
      learnedSpam: 210,
      learnedHam: 130,
      actions: null,
      statfiles: [
        { symbol: 'BAYES_SPAM', learned: 210, type: null, users: null },
        { symbol: 'BAYES_HAM', learned: 130, type: null, users: null },
      ],
    });
  });

  it('reports an unreachable controller without throwing', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const status = await getStatus();
    expect(status.reachable).toBe(false);
    expect(status.error).toContain('fetch failed');
  });
});

describe('rspamd controller statistics (real responses)', () => {
  it('parses /stat', async () => {
    fetchMock.mockResolvedValue(Response.json(fixture('stat.json')));
    const status = await getStatus();
    expect(status).toMatchObject({
      reachable: true,
      version: '4.3.3',
      scanned: 10,
      spamCount: 10,
      hamCount: 0,
      controlConnections: expect.any(Number),
      actions: {
        reject: 3,
        'soft reject': 0,
        'rewrite subject': 0,
        'add header': 7,
        greylist: 0,
        'no action': 0,
      },
    });
    expect(status.uptime).toBeGreaterThan(0);
    expect(status.avgScanTimeMs).toBeGreaterThan(0);
  });

  it('maps /graph series to actions in controller order, as msg/min', async () => {
    fetchMock.mockResolvedValue(Response.json(fixture('graph-day.json')));
    const graph = await getThroughput('day');
    expect(fetchMock.mock.calls[0]![0]).toBe('http://rspamd.test:11334/graph?type=day');
    expect(graph.points).toHaveLength(12);
    expect(graph.points.every((p, i, all) => i === 0 || p.t > all[i - 1]!.t)).toBe(true);
    const reject = graph.points.find((p) => (p.rates.reject ?? 0) > 0);
    const addHeader = graph.points.find((p) => (p.rates['add header'] ?? 0) > 0);
    expect(reject?.rates.reject).toBeCloseTo(0.016652 * 60);
    expect(addHeader?.rates['add header']).toBeCloseTo(0.039543 * 60);
    expect(reject?.t).toBeGreaterThan(1_700_000_000_000); // milliseconds
  });

  it('reports an invalid graph type from the controller as an error', async () => {
    fetchMock.mockResolvedValue(Response.json({ error: 'Invalid graph type' }));
    await expect(getThroughput('day')).resolves.toMatchObject({
      reachable: false,
      error: 'Invalid graph type',
      points: [],
    });
  });

  it('lists only symbols that fired, most hits first', async () => {
    fetchMock.mockResolvedValue(Response.json(fixture('counters.json')));
    const { symbols } = await getCounters();
    expect(symbols.length).toBe(6);
    expect(symbols.every((s) => s.hits === 7)).toBe(true);
    expect(symbols.map((s) => s.symbol)).toContain('ONCE_RECEIVED');
  });

  it('normalizes legacy /history rows, newest first', async () => {
    fetchMock.mockResolvedValue(Response.json(fixture('history-legacy.json')));
    const { rows } = await getHistory(10);
    expect(rows[0]).toMatchObject({
      action: 'reject',
      messageId: null,
      ip: null,
      score: 15,
      symbols: ['GTUBE'],
    });
    expect(rows[1]).toMatchObject({
      action: 'add header',
      messageId: 'm1@example.org',
      ip: '203.0.113.5',
      requiredScore: 15,
      size: 157,
    });
    expect(Date.parse(rows[0]!.time)).toBeGreaterThan(Date.parse(rows[1]!.time));
  });

  it('accepts version 2 history with sender, recipients and subject', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        version: 2,
        rows: [
          {
            unix_time: 1797564509,
            action: 'no action',
            score: -1.2,
            required_score: 15,
            'message-id': 'x@example.org',
            sender_mime: 'alice@example.org',
            rcpt_mime: ['bob@example.com'],
            subject: 'Hello',
            symbols: { A: { score: 0.5 }, B: { score: 2 } },
          },
        ],
      }),
    );
    const { rows } = await getHistory(10);
    expect(rows[0]).toMatchObject({
      sender: 'alice@example.org',
      recipients: ['bob@example.com'],
      subject: 'Hello',
      messageId: 'x@example.org',
      symbols: ['B', 'A'],
    });
  });

  it('caps history at the requested limit', async () => {
    const row = (i: number) => ({ unix_time: 1797564500 + i, action: 'no action', score: 0 });
    fetchMock.mockResolvedValue(Response.json(Array.from({ length: 30 }, (_, i) => row(i))));
    expect((await getHistory(5)).rows).toHaveLength(5);
  });

  describe('getRejected', () => {
    // 120 rows, every third one rejected → 40 rejects.
    const rows = Array.from({ length: 120 }, (_, i) => ({
      unix_time: 1797564500 + i,
      action: i % 3 === 0 ? 'reject' : 'no action',
      score: i,
    }));

    it('returns only rejects, newest first, a page at a time', async () => {
      fetchMock.mockResolvedValue(Response.json(rows));
      const first = await getRejected(1, 15);
      expect(first).toMatchObject({ total: 40, page: 1, pageSize: 15, pageCount: 3 });
      expect(first.rows).toHaveLength(15);
      expect(first.rows.every((r) => r.action === 'reject')).toBe(true);
      expect(first.rows[0]!.score).toBe(117);

      fetchMock.mockResolvedValue(Response.json(rows));
      const last = await getRejected(3, 15);
      expect(last.rows).toHaveLength(10);
      expect(last.rows.at(-1)!.score).toBe(0);
    });

    it('clamps a page past the end to the last page', async () => {
      fetchMock.mockResolvedValue(Response.json(rows));
      const res = await getRejected(99, 15);
      expect(res.page).toBe(3);
      expect(res.rows).toHaveLength(10);
    });

    it('reports one empty page when nothing was rejected', async () => {
      fetchMock.mockResolvedValue(Response.json([{ unix_time: 1, action: 'no action' }]));
      expect(await getRejected(1, 50)).toMatchObject({ total: 0, page: 1, pageCount: 1, rows: [] });
    });
  });
});
