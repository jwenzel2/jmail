-- Up Migration

-- What grouping messages into conversations needs from each message of a folder
-- (ids, date, subject, addresses), so it isn't read from the mail server again
-- for every session. `data` is compressed and encrypted by the API, and can
-- always be rebuilt from the mailbox.
CREATE TABLE IF NOT EXISTS mail_thread_indexes (
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  folder_hash char(64)    NOT NULL,
  data        longblob    NOT NULL,
  updated_at  datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (user_id, folder_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- Down Migration

DROP TABLE IF EXISTS mail_thread_indexes;
