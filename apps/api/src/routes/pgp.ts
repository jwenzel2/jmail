import { pgpFingerprintSchema, pgpKeyInputSchema, type PgpKeyList } from '@jmail/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../plugins/guards.js';
import {
  deletePgpKey,
  listPgpKeys,
  savePgpKey,
  TooManyPgpKeysError,
} from '../repositories/pgpKeys.js';

const params = z.object({ fingerprint: pgpFingerprintSchema });

/**
 * Storage for the user's OpenPGP keyring. Keys are opaque here: everything
 * that uses them, and every keyserver lookup, happens in the browser.
 */
export async function pgpRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAuth);

  app.get('/api/pgp/keys', async (req): Promise<PgpKeyList> => {
    return { keys: await listPgpKeys(req.currentUser!.id) };
  });

  app.put('/api/pgp/keys/:fingerprint', async (req, reply) => {
    const { fingerprint } = params.parse(req.params);
    const parsed = pgpKeyInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: 'invalid_key', message: parsed.error.issues[0]?.message ?? 'Invalid key.' });
    }
    try {
      return await savePgpKey(req.currentUser!.id, fingerprint, parsed.data);
    } catch (err) {
      if (!(err instanceof TooManyPgpKeysError)) throw err;
      return reply.code(409).send({ error: 'too_many_keys', message: 'Your keyring is full.' });
    }
  });

  app.delete('/api/pgp/keys/:fingerprint', async (req, reply) => {
    const { fingerprint } = params.parse(req.params);
    if (!(await deletePgpKey(req.currentUser!.id, fingerprint))) {
      return reply.notFound('key not found');
    }
    return { ok: true };
  });
}
