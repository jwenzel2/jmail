import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { decryptBytes, encryptBytes } from '../crypto.js';
import { expiresIn, pool, upsertClause } from '../db.js';
import type { ThreadMessage } from '../mail/threads.js';

/** Raise when what is stored per message changes; older rows are then ignored. */
const FORMAT = 1;
/** Indexes of folders nobody has opened for this long are deleted. */
const KEEP_SECONDS = 90 * 24 * 60 * 60;

export interface StoredThreadIndex {
  uidValidity: string;
  messages: ThreadMessage[];
}

interface Payload extends StoredThreadIndex {
  format: number;
  email: string;
  folder: string;
}

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const hashOf = (folder: string) => createHash('sha256').update(folder).digest('hex');

export async function saveThreadIndex(
  email: string,
  folder: string,
  index: StoredThreadIndex,
): Promise<void> {
  const payload: Payload = { format: FORMAT, email: email.toLowerCase(), folder, ...index };
  const data = encryptBytes(await compress(JSON.stringify(payload)));
  await pool.query(
    `insert into mail_thread_indexes (user_id, folder_hash, data, updated_at)
     values ((select id from users where lower(email) = lower($1)), $2, $3, now())
     ${upsertClause(['user_id', 'folder_hash'], ['data'])}`,
    [email, hashOf(folder), data],
  );
}

/** The stored index of a folder, or null when there is none that can be used. */
export async function loadThreadIndex(
  email: string,
  folder: string,
): Promise<StoredThreadIndex | null> {
  const where = `folder_hash = $1 and user_id = (select id from users where lower(email) = lower($2))`;
  const { rows } = await pool.query<{ data: Buffer }>(
    `select data from mail_thread_indexes where ${where}`,
    [hashOf(folder), email],
  );
  if (!rows[0]) return null;
  const json = await decompress(decryptBytes(rows[0].data));
  const payload = JSON.parse(json.toString('utf8')) as Payload;
  // The address check matters when a user's address was changed: the row then
  // describes another mailbox.
  if (
    payload.format !== FORMAT ||
    payload.email !== email.toLowerCase() ||
    payload.folder !== folder
  ) {
    return null;
  }
  await pool.query(`update mail_thread_indexes set updated_at = now() where ${where}`, [
    hashOf(folder),
    email,
  ]);
  return { uidValidity: payload.uidValidity, messages: payload.messages };
}

/** Deletes the indexes of folders that are no longer used, or no longer exist. */
export async function pruneThreadIndexes(): Promise<void> {
  await pool.query(`delete from mail_thread_indexes where updated_at < ${expiresIn('$1')}`, [
    -KEEP_SECONDS,
  ]);
}
