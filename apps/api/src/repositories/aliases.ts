import {
  MAX_ALIASES_PER_USER,
  type AdminAliasInput,
  type AdminAliasUpdate,
  type Alias,
} from '@jmail/shared';
import pg from 'pg';
import { config } from '../config.js';
import { pool as appPool } from '../db.js';

/**
 * The mail server's own database, separate from jmail's. Postfix reads the
 * same table, so changes here take effect on its next lookup.
 */
const aliasPool = config.ALIASES_DATABASE_URL
  ? new pg.Pool({
      connectionString: config.ALIASES_DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 5000,
    })
  : null;
// Without a listener, losing an idle connection would crash the process.
aliasPool?.on('error', () => undefined);

export const aliasesAvailable = aliasPool !== null;
export const closeAliasPool = async (): Promise<void> => aliasPool?.end();

/** The address, or the exact source and destination pair, is already in use. */
export class AliasConflictError extends Error {}

type Row = Omit<Alias, 'createdAt'> & { createdAt: Date };
const COLUMNS = `id::text as id, source, destination, enabled, created_at as "createdAt"`;
const toAlias = (row: Row): Alias => ({ ...row, createdAt: row.createdAt.toISOString() });

async function query(sql: string, params: unknown[] = []): Promise<Alias[]> {
  if (!aliasPool) throw new Error('Alias database is not configured');
  try {
    return (await aliasPool.query<Row>(sql, params)).rows.map(toAlias);
  } catch (err) {
    throw translate(err);
  }
}

function translate(err: unknown): unknown {
  return err instanceof pg.DatabaseError && err.code === '23505'
    ? new AliasConflictError('That alias already exists')
    : err;
}

export const listAllAliases = () =>
  query(`select ${COLUMNS} from public.aliases order by source, destination`);

/** Aliases that deliver to the user's own address. */
export const listUserAliases = (email: string) =>
  query(
    `select ${COLUMNS} from public.aliases where lower(destination) = lower($1) order by source`,
    [email],
  );

/**
 * Adds an alias for a user's own mailbox, refusing any address somebody else
 * receives mail at. Postfix consults aliases before mailboxes, so without
 * this a user could divert another person's mail to themselves.
 */
export async function claimAlias(email: string, source: string): Promise<Alias> {
  if (!aliasPool) throw new Error('Alias database is not configured');
  const owner = await appPool.query('select 1 from users where lower(email) = $1 limit 1', [
    source,
  ]);
  if (owner.rows.length > 0) throw new AliasConflictError('That address is already in use');

  const client = await aliasPool.connect();
  try {
    await client.query('begin');
    // UNIQUE (source, destination) doesn't stop two users claiming the same
    // source at once, so claims run one at a time.
    await client.query(`select pg_advisory_xact_lock(hashtext('jmail.aliases.claim'))`);
    const taken = await client.query(
      `select 1 from public.aliases where lower(source) = $1 or lower(destination) = $1 limit 1`,
      [source],
    );
    if (taken.rows.length > 0) throw new AliasConflictError('That address is already in use');
    const owned = await client.query<{ n: number }>(
      `select count(*)::int as n from public.aliases where lower(destination) = lower($1)`,
      [email],
    );
    if ((owned.rows[0]?.n ?? 0) >= MAX_ALIASES_PER_USER) {
      throw new AliasConflictError(`You can have at most ${MAX_ALIASES_PER_USER} aliases`);
    }
    const { rows } = await client.query<Row>(
      `insert into public.aliases (source, destination) values ($1, $2) returning ${COLUMNS}`,
      [source, email],
    );
    await client.query('commit');
    return toAlias(rows[0] as Row);
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw translate(err);
  } finally {
    client.release();
  }
}

export async function setUserAliasEnabled(
  email: string,
  id: string,
  enabled: boolean,
): Promise<Alias | null> {
  const rows = await query(
    `update public.aliases set enabled = $3
      where id = $1 and lower(destination) = lower($2) returning ${COLUMNS}`,
    [id, email, enabled],
  );
  return rows[0] ?? null;
}

export async function deleteUserAlias(email: string, id: string): Promise<Alias | null> {
  const rows = await query(
    `delete from public.aliases
      where id = $1 and lower(destination) = lower($2) returning ${COLUMNS}`,
    [id, email],
  );
  return rows[0] ?? null;
}

export async function createAlias(input: AdminAliasInput): Promise<Alias> {
  const rows = await query(
    `insert into public.aliases (source, destination, enabled)
     values ($1, $2, $3) returning ${COLUMNS}`,
    [input.source, input.destination, input.enabled],
  );
  return rows[0] as Alias;
}

export async function updateAlias(id: string, patch: AdminAliasUpdate): Promise<Alias | null> {
  const rows = await query(
    `update public.aliases
        set source = coalesce($2, source),
            destination = coalesce($3, destination),
            enabled = coalesce($4, enabled)
      where id = $1 returning ${COLUMNS}`,
    [id, patch.source ?? null, patch.destination ?? null, patch.enabled ?? null],
  );
  return rows[0] ?? null;
}

export async function deleteAlias(id: string): Promise<Alias | null> {
  const rows = await query(`delete from public.aliases where id = $1 returning ${COLUMNS}`, [id]);
  return rows[0] ?? null;
}
