import type { CalendarReminder, CalendarReminderAction } from '@jmail/shared';

/** "15 minutes before", "1 hour before", "At start of event", … */
export function reminderLabel(minutes: number): string {
  if (minutes === 0) return 'At start of event';
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'} before`;
  if (minutes % 10080 === 0) return unit(minutes / 10080, 'week');
  if (minutes % 1440 === 0) return unit(minutes / 1440, 'day');
  if (minutes % 60 === 0) return unit(minutes / 60, 'hour');
  return unit(minutes, 'minute');
}

/** All-day events are stored at UTC midnight but start at local midnight. */
export function localTime(iso: string, allDay: boolean): number {
  if (!allDay) return Date.parse(iso);
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).getTime();
}

export interface Timed extends CalendarReminder {
  fireAt: number;
  start: number;
  end: number;
}

export function withTimes(r: CalendarReminder): Timed {
  const start = localTime(r.startsAt, r.allDay);
  const end = localTime(r.endsAt, r.allDay);
  const fireAt = r.snoozedUntil ? Date.parse(r.snoozedUntil) : start - r.reminderMinutes * 60_000;
  return { ...r, start, end, fireAt };
}

export function relative(start: number, now: number, allDay: boolean): string {
  if (allDay) {
    return start <= now ? 'Today, all day' : 'All day, starting soon';
  }
  const minutes = Math.round((start - now) / 60_000);
  if (minutes === 0) return 'Starting now';
  if (minutes > 0) {
    if (minutes < 60) return `Starts in ${minutes} min`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `Starts in ${hours} h`;
    return `Starts in ${Math.round(hours / 24)} days`;
  }
  return -minutes < 60 ? `Started ${-minutes} min ago` : 'In progress';
}

/** Applies a dismiss/snooze to the cached reminder list (optimistically, or from another tab). */
export function applyToCache(
  list: { reminders: CalendarReminder[] } | undefined,
  eventId: string,
  action: CalendarReminderAction,
) {
  if (!list) return list;
  return {
    reminders:
      action.action === 'dismiss'
        ? list.reminders.filter((r) => r.eventId !== eventId)
        : list.reminders.map((r) =>
            r.eventId === eventId ? { ...r, snoozedUntil: action.until } : r,
          ),
  };
}
