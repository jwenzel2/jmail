import type {
  CalendarEvent,
  CalendarEventInput,
  CalendarEventUpdate,
  CalendarReminder,
  CalendarReminderAction,
  RecurrenceFrequency,
} from '@jmail/shared';
import { randomUUID } from 'node:crypto';
import { pool, transaction, upsertClause, type Client } from '../db.js';
import type { ImportedCalendarEvent } from '../calendar/ics.js';

/** Anything we can run a query on — the shared pool or a transaction client. */
type Queryable = Pick<Client, 'query'>;

const SELECT_EVENT = `select id,
                             ical_uid as "icalUid",
                             title,
                             description,
                             location,
                             starts_at as "startsAt",
                             ends_at as "endsAt",
                             all_day as "allDay",
                             series_id as "seriesId",
                             recurrence,
                             reminder_minutes as "reminderMinutes"
                        from calendar_events`;

const RETURNING = `returning id, ical_uid as "icalUid", title, description, location,
                             starts_at as "startsAt", ends_at as "endsAt", all_day as "allDay",
                             series_id as "seriesId", recurrence,
                             reminder_minutes as "reminderMinutes"`;

// Materialized occurrences generated per series. Bounded so a single repeating
// event never explodes the table; the window each cap covers is generous
// (daily ≈ 1y, weekly ≈ 5y, monthly ≈ 10y, yearly ≈ 30y).
const MAX_OCCURRENCES: Record<RecurrenceFrequency, number> = {
  daily: 366,
  weekly: 260,
  monthly: 120,
  yearly: 30,
};

const optional = (value: string | null | undefined): string | null | undefined => {
  if (value === undefined) return undefined;
  return value?.trim() || null;
};

function serializeDates(event: CalendarEvent): CalendarEvent {
  return {
    ...event,
    startsAt: new Date(event.startsAt).toISOString(),
    endsAt: new Date(event.endsAt).toISOString(),
  };
}

/** Advances a date by `n` periods of the given frequency (UTC calendar math). */
function addByFrequency(base: Date, freq: RecurrenceFrequency, n: number): Date {
  if (freq === 'daily') return new Date(base.getTime() + n * 86_400_000);
  if (freq === 'weekly') return new Date(base.getTime() + n * 7 * 86_400_000);
  // monthly / yearly: step whole months, clamping the day to the target month
  // (so Jan 31 → Feb 28, not Mar 3, and Feb 29 → Feb 28 on non-leap years).
  const months = (freq === 'yearly' ? 12 : 1) * n;
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth() + months;
  const day = base.getUTCDate();
  const daysInTarget = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(day, daysInTarget),
      base.getUTCHours(),
      base.getUTCMinutes(),
      base.getUTCSeconds(),
      base.getUTCMilliseconds(),
    ),
  );
}

interface EventFields {
  title: string;
  description: string | null;
  location: string | null;
  allDay: boolean;
  reminderMinutes: number | null;
}

/**
 * Inserts the future occurrences of a series (index 1..cap); the base event at
 * index 0 already exists. Each occurrence keeps the base duration and gets its
 * own ical_uid so the (user, ical_uid) unique index holds.
 */
async function insertSeriesInstances(
  db: Queryable,
  userId: string,
  seriesId: string,
  freq: RecurrenceFrequency,
  fields: EventFields,
  baseStart: Date,
  baseEnd: Date,
): Promise<void> {
  const durationMs = baseEnd.getTime() - baseStart.getTime();
  const tuples: string[] = [];
  const values: unknown[] = [];
  for (let i = 1; i < MAX_OCCURRENCES[freq]; i += 1) {
    const start = addByFrequency(baseStart, freq, i);
    const end = new Date(start.getTime() + durationMs);
    const b = values.length;
    tuples.push(
      `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11})`,
    );
    values.push(
      userId,
      `${randomUUID()}@jmail`,
      fields.title,
      fields.description,
      fields.location,
      start,
      end,
      fields.allDay,
      seriesId,
      freq,
      fields.reminderMinutes,
    );
  }
  if (tuples.length === 0) return;
  await db.query(
    `insert into calendar_events
       (user_id, ical_uid, title, description, location, starts_at, ends_at, all_day, series_id,
        recurrence, reminder_minutes)
     values ${tuples.join(',')}`,
    values,
  );
}

export async function listEvents(
  userId: string,
  from: string,
  to: string,
): Promise<CalendarEvent[]> {
  const { rows } = await pool.query<CalendarEvent>(
    `${SELECT_EVENT}
      where user_id = $1 and starts_at < $3 and ends_at > $2
      order by starts_at, ends_at, lower(title)`,
    [userId, new Date(from), new Date(to)],
  );
  return rows.map(serializeDates);
}

export async function listAllEvents(userId: string): Promise<CalendarEvent[]> {
  const { rows } = await pool.query<CalendarEvent>(
    `${SELECT_EVENT} where user_id = $1 order by starts_at, ends_at`,
    [userId],
  );
  return rows.map(serializeDates);
}

export async function getEvent(userId: string, id: string): Promise<CalendarEvent | null> {
  const { rows } = await pool.query<CalendarEvent>(
    `${SELECT_EVENT} where user_id = $1 and id = $2`,
    [userId, id],
  );
  return rows[0] ? serializeDates(rows[0]) : null;
}

export async function createEvent(
  userId: string,
  input: CalendarEventInput,
): Promise<CalendarEvent> {
  if (!input.recurrence) {
    return upsertImportedEvent(userId, { ...input, icalUid: `${randomUUID()}@jmail` });
  }

  const freq = input.recurrence;
  const seriesId = randomUUID();
  const fields: EventFields = {
    title: input.title.trim(),
    description: optional(input.description) ?? null,
    location: optional(input.location) ?? null,
    allDay: input.allDay,
    reminderMinutes: input.reminderMinutes ?? null,
  };

  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<CalendarEvent>(
      `insert into calendar_events
         (user_id, ical_uid, title, description, location, starts_at, ends_at, all_day, series_id,
          recurrence, reminder_minutes)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ${RETURNING}`,
      [
        userId,
        `${randomUUID()}@jmail`,
        fields.title,
        fields.description,
        fields.location,
        new Date(input.startsAt),
        new Date(input.endsAt),
        fields.allDay,
        seriesId,
        freq,
        fields.reminderMinutes,
      ],
    );
    await insertSeriesInstances(
      client,
      userId,
      seriesId,
      freq,
      fields,
      new Date(input.startsAt),
      new Date(input.endsAt),
    );
    await client.query('commit');
    return serializeDates(rows[0] as CalendarEvent);
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

export async function upsertImportedEvent(
  userId: string,
  input: ImportedCalendarEvent,
): Promise<CalendarEvent> {
  const { rows } = await pool.query<CalendarEvent>(
    `insert into calendar_events
       (user_id, ical_uid, title, description, location, starts_at, ends_at, all_day,
        reminder_minutes)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ${upsertClause(['user_id', 'ical_uid'], ['title', 'description', 'location', 'starts_at', 'ends_at', 'all_day', 'reminder_minutes'])}
     ${RETURNING}`,
    [
      userId,
      input.icalUid,
      input.title.trim(),
      optional(input.description),
      optional(input.location),
      new Date(input.startsAt),
      new Date(input.endsAt),
      input.allDay,
      input.reminderMinutes ?? null,
    ],
  );
  return serializeDates(rows[0] as CalendarEvent);
}

export async function updateEvent(
  userId: string,
  id: string,
  patch: CalendarEventUpdate,
): Promise<CalendarEvent | null> {
  const current = await getEvent(userId, id);
  if (!current) return null;
  const next = {
    title: patch.title?.trim() ?? current.title,
    description:
      patch.description === undefined ? current.description : (optional(patch.description) ?? null),
    location: patch.location === undefined ? current.location : (optional(patch.location) ?? null),
    startsAt: patch.startsAt ?? current.startsAt,
    endsAt: patch.endsAt ?? current.endsAt,
    allDay: patch.allDay ?? current.allDay,
    reminderMinutes:
      patch.reminderMinutes === undefined ? current.reminderMinutes : patch.reminderMinutes,
  };
  // Moving the event or changing its offset re-arms a dismissed/snoozed reminder.
  const rearm =
    Date.parse(next.startsAt) !== Date.parse(current.startsAt) ||
    next.reminderMinutes !== current.reminderMinutes;
  if (Date.parse(next.endsAt) <= Date.parse(next.startsAt)) throw new Error('invalid event range');

  // Turning a standalone event into a repeating one: assign a series and
  // materialize its future occurrences. Other recurrence transitions (frequency
  // changes, turning repetition off) go through stopRecurrenceFrom.
  const convert = current.recurrence === null && patch.recurrence != null;
  const seriesId = convert ? randomUUID() : current.seriesId;
  const recurrence = convert ? patch.recurrence! : current.recurrence;

  return transaction(async (client) => {
    await client.query(
      `update calendar_events
        set title = $3, description = $4, location = $5, starts_at = $6, ends_at = $7,
            all_day = $8, series_id = $9, recurrence = $10, reminder_minutes = $11,
            updated_at = now()
      where user_id = $1 and id = $2`,
      [
        userId,
        id,
        next.title,
        next.description,
        next.location,
        new Date(next.startsAt),
        new Date(next.endsAt),
        next.allDay,
        seriesId,
        recurrence,
        next.reminderMinutes,
      ],
    );
    if (rearm) {
      await client.query(
        'delete from calendar_reminder_state where user_id = $1 and event_id = $2',
        [userId, id],
      );
    }
    const { rows } = await client.query<CalendarEvent>(
      `${SELECT_EVENT} where user_id=$1 and id=$2`,
      [userId, id],
    );
    const saved = rows[0] ? serializeDates(rows[0]) : null;

    if (saved && convert) {
      await insertSeriesInstances(
        client,
        userId,
        seriesId as string,
        recurrence as RecurrenceFrequency,
        {
          title: next.title,
          description: next.description,
          location: next.location,
          allDay: next.allDay,
          reminderMinutes: next.reminderMinutes,
        },
        new Date(next.startsAt),
        new Date(next.endsAt),
      );
    }
    return saved;
  });
}

/**
 * Disables further repetition from a given occurrence onward: deletes every
 * later occurrence in the series, leaving this event and all earlier ones
 * intact as standalone (no-longer-repeating) events.
 */
export async function stopRecurrenceFrom(
  userId: string,
  id: string,
): Promise<CalendarEvent | null> {
  const current = await getEvent(userId, id);
  if (!current) return null;
  if (!current.seriesId) return current;

  await pool.query(
    `delete from calendar_events
      where user_id = $1 and series_id = $2 and starts_at > $3`,
    [userId, current.seriesId, new Date(current.startsAt)],
  );
  await pool.query(
    `update calendar_events
        set series_id = null, recurrence = null, updated_at = now()
      where user_id = $1 and series_id = $2`,
    [userId, current.seriesId],
  );
  return getEvent(userId, id);
}

export async function deleteEvent(userId: string, id: string): Promise<boolean> {
  const result = await pool.query('delete from calendar_events where user_id = $1 and id = $2', [
    userId,
    id,
  ]);
  return (result.rowCount ?? 0) > 0;
}

// All-day events are stored at UTC midnight but start at the user's local
// midnight, up to 14 hours either side; widen the window so they're included.
const ALL_DAY_SLACK_MS = 14 * 3_600_000;
const MAX_REMINDER_MS = 40320 * 60_000;

interface ReminderRow {
  eventId: string;
  title: string;
  location: string | null;
  startsAt: string | Date;
  endsAt: string | Date;
  allDay: boolean;
  reminderMinutes: number;
  snoozedUntil: string | Date | null;
}

/**
 * Reminders that fire within `withinMs` from now, or already fired and are
 * still relevant: not dismissed, and the event has not ended.
 */
export async function listDueReminders(
  userId: string,
  withinMs: number,
  now = new Date(),
): Promise<CalendarReminder[]> {
  const horizon = now.getTime() + withinMs;
  const { rows } = await pool.query<ReminderRow>(
    `select e.id as "eventId", e.title, e.location, e.starts_at as "startsAt",
            e.ends_at as "endsAt", e.all_day as "allDay",
            e.reminder_minutes as "reminderMinutes", s.snoozed_until as "snoozedUntil"
       from calendar_events e
       left join calendar_reminder_state s on s.event_id = e.id
      where e.user_id = $1
        and e.reminder_minutes is not null
        and e.ends_at > $2
        and e.starts_at <= $3
        and s.dismissed_at is null
      order by e.starts_at`,
    [
      userId,
      new Date(now.getTime() - ALL_DAY_SLACK_MS),
      new Date(horizon + MAX_REMINDER_MS + ALL_DAY_SLACK_MS),
    ],
  );
  return rows
    .map((row) => ({
      ...row,
      startsAt: new Date(row.startsAt).toISOString(),
      endsAt: new Date(row.endsAt).toISOString(),
      reminderMinutes: Number(row.reminderMinutes),
      snoozedUntil: row.snoozedUntil ? new Date(row.snoozedUntil).toISOString() : null,
    }))
    .filter((r) => {
      const slack = r.allDay ? ALL_DAY_SLACK_MS : 0;
      if (Date.parse(r.endsAt) + slack <= now.getTime()) return false;
      const fireAt = r.snoozedUntil
        ? Date.parse(r.snoozedUntil)
        : Date.parse(r.startsAt) - r.reminderMinutes * 60_000 - slack;
      return fireAt <= horizon;
    });
}

/** Dismisses or snoozes an occurrence's reminder. False if the event isn't the user's. */
export async function setReminderState(
  userId: string,
  eventId: string,
  action: CalendarReminderAction,
): Promise<boolean> {
  const { rows } = await pool.query<{ id: string }>(
    'select id from calendar_events where user_id = $1 and id = $2',
    [userId, eventId],
  );
  if (!rows[0]) return false;
  const dismissedAt = action.action === 'dismiss' ? new Date() : null;
  const snoozedUntil = action.action === 'snooze' ? new Date(action.until) : null;
  await pool.query(
    `insert into calendar_reminder_state (event_id, user_id, dismissed_at, snoozed_until, updated_at)
     values ($1, $2, $3, $4, now())
     ${upsertClause(['event_id'], ['dismissed_at', 'snoozed_until'])}`,
    [eventId, userId, dismissedAt, snoozedUntil],
  );
  return true;
}
