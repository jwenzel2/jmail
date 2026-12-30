import { describe, expect, it } from 'vitest';
import { formatListDate } from './format';

describe('formatListDate', () => {
  const now = new Date(2026, 11, 29, 18, 0);
  const prefs = { timeFormat: '12h', dateFormat: 'locale' } as const;
  const list = (...at: [number, number, number, number, number]) =>
    formatListDate(new Date(...at).toISOString(), prefs, now);

  it('shows the time today, in the preferred format', () => {
    expect(list(2026, 11, 29, 15, 5)).toMatch(/^0?3:05\sPM$/);
    const iso = new Date(2026, 11, 29, 15, 5).toISOString();
    expect(formatListDate(iso, { ...prefs, timeFormat: '24h' }, now)).toBe('15:05');
  });

  it('shows the weekday for the six days before', () => {
    expect(list(2026, 11, 28, 23, 59)).toBe('Mon');
    expect(list(2026, 11, 23, 0, 1)).toBe('Wed');
  });

  it('shows month and day after a week, and the year after a year', () => {
    expect(list(2026, 11, 22, 23, 0)).toBe('Dec 22');
    expect(list(2025, 11, 30, 12, 0)).toBe('Dec 30');
    expect(list(2025, 11, 29, 12, 0)).toBe('Dec 29, 2025');
  });
});
