-- Up Migration

-- OpenPGP keys: the user's own (with a private key) and their correspondents'.
-- Private keys are encrypted with the user's passphrase in the browser before
-- they get here. The server never sees the passphrase and cannot use them.
CREATE TABLE IF NOT EXISTS pgp_keys (
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  fingerprint varchar(64) NOT NULL,
  public_key  mediumtext NOT NULL,
  private_key mediumtext,
  verified    boolean     NOT NULL DEFAULT false,
  source      varchar(300) NOT NULL DEFAULT '',
  created_at  datetime(3) NOT NULL DEFAULT current_timestamp(3),
  updated_at  datetime(3) NOT NULL DEFAULT current_timestamp(3),
  PRIMARY KEY (user_id, fingerprint)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- Down Migration

DROP TABLE IF EXISTS pgp_keys;
