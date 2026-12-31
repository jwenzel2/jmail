import { MAX_PGP_KEYS, type PgpKey, type PgpKeyInput } from '@jmail/shared';
import { pool, transaction, upsertClause } from '../db.js';

type KeyRow = Omit<PgpKey, 'createdAt'> & { createdAt: string | Date };

const SELECT = `select fingerprint, public_key as "publicKey", private_key as "privateKey",
                       verified, source, created_at as "createdAt"
                  from pgp_keys`;

const toKey = (row: KeyRow): PgpKey => ({
  ...row,
  verified: Boolean(row.verified),
  createdAt: new Date(row.createdAt).toISOString(),
});

export async function listPgpKeys(userId: string): Promise<PgpKey[]> {
  const { rows } = await pool.query<KeyRow>(
    `${SELECT} where user_id = $1 order by created_at, fingerprint`,
    [userId],
  );
  return rows.map(toKey);
}

export class TooManyPgpKeysError extends Error {}

/** Adds or updates a key. Whatever `input` leaves out keeps its value. */
export async function savePgpKey(
  userId: string,
  fingerprint: string,
  input: PgpKeyInput,
): Promise<PgpKey> {
  return transaction(async (client) => {
    const { rows } = await client.query<KeyRow>(
      `${SELECT} where user_id = $1 and fingerprint = $2 for update`,
      [userId, fingerprint],
    );
    const current = rows[0];
    if (!current) {
      const count = await client.query<{ n: number | string }>(
        'select count(*) as n from pgp_keys where user_id = $1',
        [userId],
      );
      if (Number(count.rows[0]?.n ?? 0) >= MAX_PGP_KEYS) throw new TooManyPgpKeysError();
    }
    await client.query(
      `insert into pgp_keys (user_id, fingerprint, public_key, private_key, verified, source)
       values ($1, $2, $3, $4, $5, $6)
       ${upsertClause(['user_id', 'fingerprint'], ['public_key', 'private_key', 'verified', 'source'])}`,
      [
        userId,
        fingerprint,
        input.publicKey,
        input.privateKey ?? current?.privateKey ?? null,
        input.verified ?? Boolean(current?.verified),
        input.source ?? current?.source ?? '',
      ],
    );
    const saved = await client.query<KeyRow>(`${SELECT} where user_id = $1 and fingerprint = $2`, [
      userId,
      fingerprint,
    ]);
    return toKey(saved.rows[0] as KeyRow);
  });
}

export async function deletePgpKey(userId: string, fingerprint: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    'delete from pgp_keys where user_id = $1 and fingerprint = $2',
    [userId, fingerprint],
  );
  return (rowCount ?? 0) > 0;
}
