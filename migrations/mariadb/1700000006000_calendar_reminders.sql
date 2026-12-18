-- Up Migration

-- Minutes before the start to remind (null = no reminder). Every occurrence of
-- a series carries its own value, like the other event fields.
ALTER TABLE calendar_events
  ADD COLUMN IF NOT EXISTS reminder_minutes integer
    CHECK (reminder_minutes BETWEEN 0 AND 40320);

-- Snooze / dismiss state of an occurrence's reminder. Deleted (re-arming the
-- reminder) when the event's start or reminder offset changes.
CREATE TABLE IF NOT EXISTS calendar_reminder_state (
  event_id      uuid PRIMARY KEY REFERENCES calendar_events (id) ON DELETE CASCADE,
  user_id       uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  dismissed_at  datetime(3),
  snoozed_until datetime(3),
  updated_at    datetime(3) NOT NULL DEFAULT current_timestamp(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE INDEX IF NOT EXISTS calendar_reminder_state_user_idx ON calendar_reminder_state (user_id);

-- Down Migration

DROP TABLE IF EXISTS calendar_reminder_state;
ALTER TABLE calendar_events DROP COLUMN IF EXISTS reminder_minutes;
