-- Up Migration

-- OpenPGP keys: the user's own (with a private key) and their correspondents'.
-- Private keys are encrypted with the user's passphrase in the browser before
-- they get here. The server never sees the passphrase and cannot use them.
CREATE TABLE pgp_keys (
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  fingerprint varchar(64) NOT NULL,
  public_key  text NOT NULL,
  private_key text,
  verified    boolean     NOT NULL DEFAULT false,
  source      varchar(300) NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, fingerprint)
);

-- Down Migration

DROP TABLE IF EXISTS pgp_keys;
