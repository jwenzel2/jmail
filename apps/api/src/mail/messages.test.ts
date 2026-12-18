import { describe, expect, it } from 'vitest';
import type { MessageSummary } from '@jmail/shared';
import {
  applyMessageListOptions,
  extractRawHeaders,
  pageUidsByDate,
  parseMessageHeaderDate,
} from './messages.js';

describe('extractRawHeaders', () => {
  it('extracts CRLF-separated headers', () => {
    expect(
      extractRawHeaders(Buffer.from('From: sender@example.com\r\nSubject: Hello\r\n\r\nBody')),
    ).toBe('From: sender@example.com\r\nSubject: Hello');
  });

  it('extracts LF-separated headers', () => {
    expect(extractRawHeaders(Buffer.from('From: sender@example.com\nSubject: Hello\n\nBody'))).toBe(
      'From: sender@example.com\nSubject: Hello',
    );
  });
});

describe('parseMessageHeaderDate', () => {
  it('parses RFC 5322 Date header values', () => {
    expect(parseMessageHeaderDate('Tue, 17 Jun 2025 09:30:00 -0500').toISOString()).toBe(
      '2025-06-17T14:30:00.000Z',
    );
  });

  it('normalizes invalid or missing message dates to the beginning of time', () => {
    expect(parseMessageHeaderDate(undefined).toISOString()).toBe('1970-01-01T00:00:00.000Z');
    expect(parseMessageHeaderDate('not a date').toISOString()).toBe('1970-01-01T00:00:00.000Z');
  });
});

const baseSummary: MessageSummary = {
  uid: 1,
  subject: 'Alpha',
  from: [{ name: null, address: 'a@example.com' }],
  to: [],
  date: '2026-01-01T00:00:00.000Z',
  seen: true,
  flagged: false,
  answered: false,
  hasAttachments: false,
  preview: '',
  size: 100,
};

describe('applyMessageListOptions', () => {
  const messages: MessageSummary[] = [
    baseSummary,
    {
      ...baseSummary,
      uid: 2,
      subject: 'Bravo',
      from: [{ name: null, address: 'z@example.com' }],
      date: '2026-01-03T00:00:00.000Z',
      seen: false,
      hasAttachments: true,
      size: 300,
    },
    {
      ...baseSummary,
      uid: 3,
      subject: 'Charlie',
      from: [{ name: null, address: 'm@example.com' }],
      date: '2026-01-02T00:00:00.000Z',
      flagged: true,
      answered: true,
      size: 200,
    },
  ];

  it('filters unread and attachment messages', () => {
    expect(applyMessageListOptions(messages, 'unread', 'dateDesc').map((m) => m.uid)).toEqual([2]);
    expect(
      applyMessageListOptions(messages, 'hasAttachments', 'dateDesc').map((m) => m.uid),
    ).toEqual([2]);
  });

  it('sorts by date, sender, and size', () => {
    expect(applyMessageListOptions(messages, 'all', 'dateAsc').map((m) => m.uid)).toEqual([
      1, 3, 2,
    ]);
    expect(applyMessageListOptions(messages, 'all', 'fromDesc').map((m) => m.uid)).toEqual([
      2, 3, 1,
    ]);
    expect(applyMessageListOptions(messages, 'all', 'sizeDesc').map((m) => m.uid)).toEqual([
      2, 3, 1,
    ]);
  });

  it('keeps messages without valid Date headers at the end of newest-first sorting', () => {
    expect(
      applyMessageListOptions(
        [
          ...messages,
          { ...baseSummary, uid: 4, subject: 'No Date', date: '1970-01-01T00:00:00.000Z' },
        ],
        'all',
        'dateDesc',
      ).map((m) => m.uid),
    ).toEqual([2, 3, 1, 4]);
  });
});

describe('pageUidsByDate', () => {
  // Delivery (UID) order deliberately differs from Date order, with ties, as
  // with moved or imported mail. The cold-cache page must match the page the
  // full listing gives, or the list reshuffles once the full cache is ready.
  const day = (n: number) => `2026-01-${String(n).padStart(2, '0')}T00:00:00.000Z`;
  const folder: MessageSummary[] = [7, 1, 9, 3, 3, 8, 2, 9, 5, 1, 6, 4].map((d, i) => ({
    ...baseSummary,
    uid: i + 1,
    date: day(d),
  }));
  const keys = folder.map((m) => ({ uid: m.uid, time: Date.parse(m.date) }));

  it.each(['dateDesc', 'dateAsc'] as const)('agrees with the full listing for %s', (sort) => {
    const full = applyMessageListOptions(folder, 'all', sort).map((m) => m.uid);
    for (const page of [1, 2, 3, 4]) {
      expect(pageUidsByDate(keys, sort, page, 5)).toEqual(full.slice((page - 1) * 5, page * 5));
    }
  });
});
