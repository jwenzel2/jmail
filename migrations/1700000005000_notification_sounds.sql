-- Up Migration

-- User-uploaded notification sounds (new mail, calendar reminders). Small
-- files only: the API caps each at 512 KB and each user at 10 sounds.
CREATE TABLE notification_sounds (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       text        NOT NULL,
  mime_type  text        NOT NULL,
  size       integer     NOT NULL,
  data       bytea       NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_sounds_user_id_idx ON notification_sounds (user_id);

-- Down Migration

DROP TABLE IF EXISTS notification_sounds;
