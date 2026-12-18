import { mergePrefs, parsePrefs, type UserPrefs, type UserPrefsPatch } from '@jmail/shared';
import { pool, upsertClause } from '../db.js';

/** Postgres returns jsonb as an object; MariaDB may return JSON as text. */
function decode(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return {};
  }
}

async function readStored(userId: string): Promise<unknown> {
  const { rows } = await pool.query<{ prefs: unknown }>(
    'select prefs from user_prefs where user_id = $1',
    [userId],
  );
  return rows[0] ? decode(rows[0].prefs) : {};
}

/** A user's preferences with defaults applied; users with no row get all defaults. */
export async function getPrefs(userId: string): Promise<UserPrefs> {
  return parsePrefs(await readStored(userId));
}

/** Deep-merges a patch into the stored preferences and returns the result. */
export async function updatePrefs(userId: string, patch: UserPrefsPatch): Promise<UserPrefs> {
  const next = mergePrefs(await readStored(userId), patch);
  await pool.query(
    `insert into user_prefs (user_id, prefs, updated_at)
     values ($1, $2, now())
     ${upsertClause(['user_id'], ['prefs'])}`,
    [userId, JSON.stringify(next)],
  );
  return next;
}
