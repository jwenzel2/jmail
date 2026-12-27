import {
  adminAliasInputSchema,
  adminAliasUpdateSchema,
  userAliasInputSchema,
  userAliasUpdateSchema,
  type AdminAliasList,
  type Alias,
  type UserAliasList,
} from '@jmail/shared';
import type { FastifyError, FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { requireAdmin, requireAuth } from '../plugins/guards.js';
import {
  AliasConflictError,
  aliasesAvailable,
  claimAlias,
  createAlias,
  deleteAlias,
  deleteUserAlias,
  listAllAliases,
  listUserAliases,
  setUserAliasEnabled,
  updateAlias,
} from '../repositories/aliases.js';
import { recordAudit } from '../repositories/audit.js';
import { aliasRefusal } from '../services/aliasRules.js';

// Up to 18 digits always fits in a BIGINT.
const idParams = z.object({ id: z.string().regex(/^\d{1,18}$/, 'Invalid alias id') });

const audit = (req: FastifyRequest, action: string, alias: Alias) =>
  recordAudit({
    userId: req.currentUser!.id,
    action,
    target: `${alias.source} → ${alias.destination}`,
    detail: { id: alias.id, enabled: alias.enabled },
  });

/** Error responses the alias pages can show as they are. */
function handleErrors(app: FastifyInstance): void {
  app.setErrorHandler(async (error: FastifyError | Error, req, reply) => {
    if (error instanceof z.ZodError) {
      return reply.badRequest(error.issues[0]?.message ?? 'Invalid request');
    }
    if (error instanceof AliasConflictError) return reply.conflict(error.message);
    if ('statusCode' in error && error.statusCode && error.statusCode < 500) throw error;
    // Database errors can name hosts and roles: log them, don't return them.
    req.log.error({ err: error }, 'alias request failed');
    if ('code' in error && error.code === '42501') {
      return reply.serviceUnavailable(
        "jmail's database role isn't allowed to do this. An administrator needs to grant it access to the alias table.",
      );
    }
    return reply.serviceUnavailable('The alias database is unavailable. Try again later.');
  });
}

/** Signed-in users managing the aliases that deliver to their own mailbox. */
export async function aliasRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAuth);
  handleErrors(app);

  app.get('/api/aliases', async (req): Promise<UserAliasList> => {
    if (!aliasesAvailable) return { available: false, domains: [], aliases: [] };
    return {
      available: true,
      domains: config.ALIAS_DOMAINS,
      aliases: await listUserAliases(req.currentUser!.email),
    };
  });
  if (!aliasesAvailable) return;

  app.post('/api/aliases', async (req, reply) => {
    const { source } = userAliasInputSchema.parse(req.body);
    const refusal = aliasRefusal(source, {
      domains: config.ALIAS_DOMAINS,
      reserved: config.ALIAS_RESERVED,
    });
    if (refusal) return reply.badRequest(refusal);
    const alias = await claimAlias(req.currentUser!.email, source);
    await audit(req, 'alias.create', alias);
    return reply.code(201).send(alias);
  });

  app.patch('/api/aliases/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const { enabled } = userAliasUpdateSchema.parse(req.body);
    const alias = await setUserAliasEnabled(req.currentUser!.email, id, enabled);
    if (!alias) return reply.notFound('Alias not found');
    await audit(req, 'alias.update', alias);
    return alias;
  });

  app.delete('/api/aliases/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const alias = await deleteUserAlias(req.currentUser!.email, id);
    if (!alias) return reply.notFound('Alias not found');
    await audit(req, 'alias.delete', alias);
    return { ok: true };
  });
}

/** Admins managing every alias, with any source and destination. */
export async function adminAliasRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdmin);
  handleErrors(app);

  app.get('/api/admin/aliases', async (): Promise<AdminAliasList> => ({
    available: aliasesAvailable,
    aliases: aliasesAvailable ? await listAllAliases() : [],
  }));
  if (!aliasesAvailable) return;

  app.post('/api/admin/aliases', async (req, reply) => {
    const alias = await createAlias(adminAliasInputSchema.parse(req.body));
    await audit(req, 'alias.admin.create', alias);
    return reply.code(201).send(alias);
  });

  app.patch('/api/admin/aliases/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const alias = await updateAlias(id, adminAliasUpdateSchema.parse(req.body));
    if (!alias) return reply.notFound('Alias not found');
    await audit(req, 'alias.admin.update', alias);
    return alias;
  });

  app.delete('/api/admin/aliases/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const alias = await deleteAlias(id);
    if (!alias) return reply.notFound('Alias not found');
    await audit(req, 'alias.admin.delete', alias);
    return { ok: true };
  });
}
