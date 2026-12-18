import type { NotificationSound, SoundMimeType } from '@jmail/shared';
import { randomUUID } from 'node:crypto';
import { pool } from '../db.js';

interface SoundRow {
  id: string;
  name: string;
  mimeType: SoundMimeType;
  size: number;
  createdAt: string | Date;
}

const toSound = (row: SoundRow): NotificationSound => ({
  ...row,
  size: Number(row.size),
  createdAt: new Date(row.createdAt).toISOString(),
});

const META = `id, name, mime_type as "mimeType", size, created_at as "createdAt"`;

export async function listSounds(userId: string): Promise<NotificationSound[]> {
  const { rows } = await pool.query<SoundRow>(
    `select ${META} from notification_sounds where user_id = $1 order by created_at, name`,
    [userId],
  );
  return rows.map(toSound);
}

export async function countSounds(userId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number | string }>(
    'select count(*) as n from notification_sounds where user_id = $1',
    [userId],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function createSound(
  userId: string,
  input: { name: string; mimeType: SoundMimeType; data: Buffer },
): Promise<NotificationSound> {
  const id = randomUUID();
  await pool.query(
    `insert into notification_sounds (id, user_id, name, mime_type, size, data)
     values ($1, $2, $3, $4, $5, $6)`,
    [id, userId, input.name, input.mimeType, input.data.length, input.data],
  );
  const { rows } = await pool.query<SoundRow>(
    `select ${META} from notification_sounds where id = $1`,
    [id],
  );
  return toSound(rows[0] as SoundRow);
}

/** The audio bytes of one of the user's own sounds. */
export async function getSoundData(
  userId: string,
  id: string,
): Promise<{ mimeType: SoundMimeType; data: Buffer } | null> {
  const { rows } = await pool.query<{ mimeType: SoundMimeType; data: Buffer | Uint8Array }>(
    `select mime_type as "mimeType", data from notification_sounds where user_id = $1 and id = $2`,
    [userId, id],
  );
  const row = rows[0];
  return row ? { mimeType: row.mimeType, data: Buffer.from(row.data) } : null;
}

export async function deleteSound(userId: string, id: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    'delete from notification_sounds where user_id = $1 and id = $2',
    [userId, id],
  );
  return (rowCount ?? 0) > 0;
}
