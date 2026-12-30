-- Up Migration

-- What grouping messages into conversations needs from each message of a folder
-- (ids, date, subject, addresses), so it isn't read from the mail server again
-- for every session. `data` is compressed and encrypted by the API, and can
-- always be rebuilt from the mailbox.
CREATE TABLE mail_thread_indexes (
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  folder_hash char(64)    NOT NULL,
  data        bytea       NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, folder_hash)
);

-- Down Migration

DROP TABLE IF EXISTS mail_thread_indexes;
