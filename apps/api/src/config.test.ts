import { expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://localhost/test';
  process.env.SESSION_SECRET ??= 'test-session-secret';
  process.env.TOKEN_ENCRYPTION_KEY ??= 'ab'.repeat(32);
});
import { isWellFormedPostgresUrl } from './config.js';

it.each([
  'postgres://u:secret@127.0.0.1:5432/mailrouting',
  'postgresql://u:a%23b%2Fc%40d@db.example.org/mailrouting?sslmode=require',
  'postgres://u:pw@[::1]:5432/mailrouting',
  'postgres://u:pw@/mailrouting?host=/run/postgresql',
])('accepts %s', (url) => expect(isWellFormedPostgresUrl(url)).toBe(true));

it.each([
  'mariadb://u:pw@127.0.0.1/mailrouting',
  'postgres://u:ab#cd@127.0.0.1/mailrouting',
  'postgres://u:ab/cd@127.0.0.1/mailrouting',
  'postgres://u:ab?cd@127.0.0.1/mailrouting',
  'postgres://u:ab@cd/ef@127.0.0.1/mailrouting',
  'postgres://u:ab@cd#ef@127.0.0.1/mailrouting',
])('rejects %s', (url) => expect(isWellFormedPostgresUrl(url)).toBe(false));
