-- Up Migration

-- Minutes before the start to remind (null = no reminder). Every occurrence of
-- a series carries its own value, like the other event fields.
ALTER TABLE calendar_events
  ADD COLUMN reminder_minutes integer
    CHECK (reminder_minutes BETWEEN 0 AND 40320);

-- Snooze / dismiss state of an occurrence's reminder. Deleted (re-arming the
-- reminder) when the event's start or reminder offset changes.
CREATE TABLE calendar_reminder_state (
  event_id      uuid PRIMARY KEY REFERENCES calendar_events (id) ON DELETE CASCADE,
  user_id       uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  dismissed_at  timestamptz,
  snoozed_until timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX calendar_reminder_state_user_idx ON calendar_reminder_state (user_id);
CREATE INDEX calendar_events_user_reminder_idx
  ON calendar_events (user_id, starts_at)
  WHERE reminder_minutes IS NOT NULL;

-- Down Migration

DROP INDEX IF EXISTS calendar_events_user_reminder_idx;
DROP TABLE IF EXISTS calendar_reminder_state;
ALTER TABLE calendar_events DROP COLUMN IF EXISTS reminder_minutes;
