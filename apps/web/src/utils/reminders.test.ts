import { describe, expect, it } from 'vitest';
import { applyToCache, relative, reminderLabel, withTimes } from './reminders';

describe('reminderLabel', () => {
  it('uses the largest whole unit', () => {
    expect(reminderLabel(0)).toBe('At start of event');
    expect(reminderLabel(1)).toBe('1 minute before');
    expect(reminderLabel(15)).toBe('15 minutes before');
    expect(reminderLabel(60)).toBe('1 hour before');
    expect(reminderLabel(90)).toBe('90 minutes before');
    expect(reminderLabel(1440)).toBe('1 day before');
    expect(reminderLabel(10080)).toBe('1 week before');
  });
});

describe('reminder timing', () => {
  const base = {
    eventId: '74a9e964-13c2-49ea-9610-8e419d14fb39',
    title: 'Standup',
    location: null,
    startsAt: '2026-06-15T14:00:00.000Z',
    endsAt: '2026-06-15T14:15:00.000Z',
    allDay: false,
    reminderMinutes: 10,
    snoozedUntil: null,
  };

  it('fires the offset before a timed start', () => {
    expect(withTimes(base).fireAt).toBe(Date.parse('2026-06-15T13:50:00.000Z'));
  });

  it('uses the snooze time when snoozed', () => {
    const snoozed = { ...base, snoozedUntil: '2026-06-15T13:57:00.000Z' };
    expect(withTimes(snoozed).fireAt).toBe(Date.parse(snoozed.snoozedUntil));
  });

  it('anchors all-day events to local midnight', () => {
    const allDay = {
      ...base,
      allDay: true,
      startsAt: '2026-06-15T00:00:00.000Z',
      endsAt: '2026-06-16T00:00:00.000Z',
      reminderMinutes: 60,
    };
    const timed = withTimes(allDay);
    expect(timed.start).toBe(new Date(2026, 5, 15).getTime());
    expect(timed.end).toBe(new Date(2026, 5, 16).getTime());
    expect(timed.fireAt).toBe(new Date(2026, 5, 14, 23).getTime());
  });

  it('describes time to start', () => {
    const start = Date.parse(base.startsAt);
    expect(relative(start, start - 12 * 60_000, false)).toBe('Starts in 12 min');
    expect(relative(start, start, false)).toBe('Starting now');
    expect(relative(start, start + 3 * 60_000, false)).toBe('Started 3 min ago');
  });

  it('applies dismiss and snooze to a cached list', () => {
    const list = { reminders: [base] };
    expect(applyToCache(list, base.eventId, { action: 'dismiss' })?.reminders).toEqual([]);
    const until = '2026-06-15T13:55:00.000Z';
    expect(
      applyToCache(list, base.eventId, { action: 'snooze', until })?.reminders[0]?.snoozedUntil,
    ).toBe(until);
  });
});
