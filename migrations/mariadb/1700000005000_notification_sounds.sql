-- Up Migration

-- User-uploaded notification sounds (new mail, calendar reminders). Small
-- files only: the API caps each at 512 KB and each user at 10 sounds.
CREATE TABLE IF NOT EXISTS notification_sounds (
  id         uuid PRIMARY KEY DEFAULT (uuid()),
  user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       text        NOT NULL,
  mime_type  text        NOT NULL,
  size       integer     NOT NULL,
  data       mediumblob  NOT NULL,
  created_at datetime(3) NOT NULL DEFAULT current_timestamp(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE INDEX IF NOT EXISTS notification_sounds_user_id_idx ON notification_sounds (user_id);

-- Down Migration

DROP TABLE IF EXISTS notification_sounds;
