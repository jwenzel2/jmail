import { userPrefsPatchSchema, type UserPrefs } from '@jmail/shared';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../plugins/guards.js';
import { getPrefs, updatePrefs } from '../repositories/prefs.js';

/** The signed-in user's own preferences. */
export async function prefsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAuth);

  app.get('/api/prefs', async (req): Promise<UserPrefs> => getPrefs(req.currentUser!.id));

  app.patch('/api/prefs', async (req, reply) => {
    const parsed = userPrefsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_prefs', message: parsed.error.message });
    }
    return updatePrefs(req.currentUser!.id, parsed.data);
  });
}
