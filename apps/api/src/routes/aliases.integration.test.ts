import { randomUUID } from 'node:crypto';
import sensible from '@fastify/sensible';
import type { Alias, CurrentUser, UserAliasList } from '@jmail/shared';
import Fastify from 'fastify';
import { expect, it } from 'vitest';

// Opt in with a migrated test database, plus ALIASES_DATABASE_URL pointing at
// a database with the public.aliases table and ALIAS_DOMAINS=example.org.
// Rows are tagged with a unique suffix and removed afterwards.
it.skipIf(process.env.JMAIL_DB_TEST !== '1' || !process.env.ALIASES_DATABASE_URL)(
  'lets users manage only their own aliases and admins manage all of them',
  async () => {
    const { pool, closePool } = await import('../db.js');
    const { upsertUser } = await import('../repositories/users.js');
    const { closeAliasPool, listAllAliases, deleteAlias } =
      await import('../repositories/aliases.js');
    const { adminAliasRoutes, aliasRoutes } = await import('./aliases.js');

    const tag = randomUUID().slice(0, 8);
    const at = (name: string) => `${name}-${tag}@example.org`;
    const makeUser = (name: string, isAdmin = false) =>
      upsertUser({ sub: `${name}-${tag}`, email: at(name), displayName: null, isAdmin });

    let current: CurrentUser | null = null;
    const app = Fastify();
    await app.register(sensible);
    app.decorateRequest('currentUser', null);
    app.addHook('onRequest', async (req) => {
      req.currentUser = current;
    });
    await app.register(aliasRoutes);
    await app.register(adminAliasRoutes);
    const call = async (
      user: CurrentUser | null,
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
      url: string,
      payload?: object,
    ) => {
      current = user;
      const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json<Alias & { message: string }>() };
    };
    const mine = async (user: CurrentUser) => {
      const { body } = await call(user, 'GET', '/api/aliases');
      return (body as unknown as UserAliasList).aliases.map((a) => a.source);
    };

    try {
      // Mixed case in the login address must still match its aliases.
      const alice = { ...(await makeUser('alice')), email: at('Alice') };
      const bob = await makeUser('bob');
      const admin = await makeUser('boss', true);

      // Guards.
      expect((await call(null, 'GET', '/api/aliases')).status).toBe(401);
      expect((await call(alice, 'GET', '/api/admin/aliases')).status).toBe(403);
      const forbidden = { source: at('x'), destination: at('alice'), enabled: true };
      expect((await call(alice, 'POST', '/api/admin/aliases', forbidden)).status).toBe(403);

      // Create; a destination in the body is ignored.
      const shop = await call(alice, 'POST', '/api/aliases', {
        source: at('Shop'),
        destination: at('bob'),
      });
      expect(shop.status).toBe(201);
      expect(shop.body).toMatchObject({
        source: at('shop'),
        destination: at('Alice'),
        enabled: true,
      });
      expect(await mine(alice)).toEqual([at('shop')]);
      expect(await mine(bob)).toEqual([]);

      // Addresses that belong to somebody else, or to nobody in particular.
      const claim = async (user: CurrentUser, source: string) =>
        (await call(user, 'POST', '/api/aliases', { source })).status;
      expect(await claim(bob, at('alice'))).toBe(409);
      expect(await claim(bob, at('shop'))).toBe(409);
      expect(await claim(bob, 'postmaster@example.org')).toBe(400);
      expect(await claim(bob, `x-${tag}@gmail.com`)).toBe(400);
      expect(await claim(bob, '@example.org')).toBe(400);

      // Another user's alias looks like it doesn't exist.
      const url = `/api/aliases/${shop.body.id}`;
      expect((await call(bob, 'PATCH', url, { enabled: false })).status).toBe(404);
      expect((await call(bob, 'DELETE', url)).status).toBe(404);
      expect((await call(alice, 'PATCH', url, { enabled: false })).body.enabled).toBe(false);
      expect(await claim(bob, at('shop'))).toBe(409); // still alice's while disabled

      // Simultaneous claims: one winner.
      const { claimAlias } = await import('../repositories/aliases.js');
      const race = await Promise.allSettled([
        claimAlias(alice.email, at('race')),
        claimAlias(bob.email, at('race')),
      ]);
      expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

      // Admins: any destination, duplicates refused, reassign, delete.
      const group = { source: at('team'), destination: at('alice'), enabled: true };
      const team = await call(admin, 'POST', '/api/admin/aliases', group);
      expect(team.status).toBe(201);
      expect((await call(admin, 'POST', '/api/admin/aliases', group)).status).toBe(409);
      expect(await mine(alice)).toContain(at('team'));
      const teamUrl = `/api/admin/aliases/${team.body.id}`;
      const moved = await call(admin, 'PATCH', teamUrl, { destination: at('bob') });
      expect(moved.body).toMatchObject({ source: at('team'), destination: at('bob') });
      expect(await mine(alice)).not.toContain(at('team'));
      expect(await mine(bob)).toContain(at('team'));
      expect((await call(admin, 'DELETE', `/api/admin/aliases/${shop.body.id}`)).status).toBe(200);
      expect((await call(admin, 'DELETE', teamUrl)).status).toBe(200);
      expect((await call(admin, 'DELETE', teamUrl)).status).toBe(404);

      const log = await pool.query<{ action: string }>(
        'select action from audit_log where user_id = $1 order by id',
        [admin.id],
      );
      expect(log.rows.map((r) => r.action)).toEqual([
        'alias.admin.create',
        'alias.admin.update',
        'alias.admin.delete',
        'alias.admin.delete',
      ]);
    } finally {
      for (const alias of await listAllAliases()) {
        if (alias.source.includes(tag)) await deleteAlias(alias.id);
      }
      await pool.query('delete from users where oidc_sub like $1', [`%-${tag}`]);
      await app.close();
      await closeAliasPool();
      await closePool();
    }
  },
);
