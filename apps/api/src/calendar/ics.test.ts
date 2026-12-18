import type { CalendarEvent } from '@jmail/shared';
import { describe, expect, it } from 'vitest';
import { createIcs, parseDurationMinutes, parseIcs } from './ics.js';

const event: CalendarEvent = {
  id: '74a9e964-13c2-49ea-9610-8e419d14fb39',
  icalUid: 'planning@example.com',
  title: 'Planning, review',
  description: 'Line one\nLine two',
  location: 'Room 1',
  startsAt: '2026-06-15T14:00:00.000Z',
  endsAt: '2026-06-15T15:00:00.000Z',
  allDay: false,
  seriesId: null,
  recurrence: null,
  reminderMinutes: null,
};

describe('ICS codec', () => {
  it('round trips timed events', () => {
    expect(parseIcs(createIcs([event]))[0]).toMatchObject({
      icalUid: event.icalUid,
      title: event.title,
      description: event.description,
      location: event.location,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      allDay: false,
    });
  });

  it('imports all-day events and unfolded lines', () => {
    const imported = parseIcs(
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:day@example.com\r\nDTSTART;VALUE=DATE:20260615\r\nDTEND;VALUE=DATE:20260616\r\nSUMMARY:Long\r\n title\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
    );
    expect(imported[0]).toMatchObject({
      title: 'Longtitle',
      startsAt: '2026-06-15T00:00:00.000Z',
      endsAt: '2026-06-16T00:00:00.000Z',
      allDay: true,
    });
  });

  it('imports events with named time zones', () => {
    const imported = parseIcs(
      'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:tz@example.com\r\nDTSTART;TZID=America/Chicago:20260615T090000\r\nDTEND;TZID=America/Chicago:20260615T100000\r\nSUMMARY:Local time\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
    );
    expect(imported[0]).toMatchObject({
      startsAt: '2026-06-15T14:00:00.000Z',
      endsAt: '2026-06-15T15:00:00.000Z',
    });
  });

  it('round trips reminders as VALARM triggers', () => {
    for (const reminderMinutes of [0, 15, 90, 1440, 10080]) {
      expect(parseIcs(createIcs([{ ...event, reminderMinutes }]))[0]?.reminderMinutes).toBe(
        reminderMinutes,
      );
    }
    expect(parseIcs(createIcs([event]))[0]?.reminderMinutes).toBeNull();
  });

  it('keeps alarm properties out of the event', () => {
    const imported = parseIcs(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:alarm@example.com',
        'DTSTART:20260615T140000Z',
        'DTEND:20260615T150000Z',
        'SUMMARY:Standup',
        'DESCRIPTION:Event notes',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:Reminder text',
        'TRIGGER;RELATED=START:-PT10M',
        'END:VALARM',
        'BEGIN:VALARM',
        'TRIGGER:-P1D',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    );
    expect(imported[0]).toMatchObject({ description: 'Event notes', reminderMinutes: 10 });
  });

  it('imports absolute triggers and ignores ones it cannot represent', () => {
    const withTrigger = (trigger: string) =>
      parseIcs(
        `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:t@example.com\r\nDTSTART:20260615T140000Z\r\nDTEND:20260615T150000Z\r\nSUMMARY:x\r\nBEGIN:VALARM\r\n${trigger}\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`,
      )[0]?.reminderMinutes;
    expect(withTrigger('TRIGGER;VALUE=DATE-TIME:20260615T133000Z')).toBe(30);
    expect(withTrigger('TRIGGER;RELATED=END:-PT5M')).toBeNull();
    expect(withTrigger('TRIGGER:PT5M')).toBeNull();
  });

  it('parses RFC 5545 durations', () => {
    expect(parseDurationMinutes('-PT15M')).toBe(-15);
    expect(parseDurationMinutes('-PT1H30M')).toBe(-90);
    expect(parseDurationMinutes('-P1DT2H')).toBe(-1560);
    expect(parseDurationMinutes('-P2W')).toBe(-20160);
    expect(parseDurationMinutes('PT0S')).toBe(0);
    expect(parseDurationMinutes('P')).toBeNull();
    expect(parseDurationMinutes('soon')).toBeNull();
  });
});
