import {
  brandingUpdateSchema,
  rspamdGraphTypeSchema,
  type AuditList,
  type RspamdCounters,
  type RspamdHistory,
  type RspamdStatus,
  type RspamdThroughput,
} from '@jmail/shared';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { requireAdmin } from '../plugins/guards.js';
import { listAudit, recordAudit } from '../repositories/audit.js';
import { updateBranding } from '../repositories/branding.js';
import { getCounters, getHistory, getStatus, getThroughput } from '../services/rspamd.js';

const graphQuery = z.object({ type: rspamdGraphTypeSchema.default('day') });
const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Admin-only management endpoints (branding, Rspamd status, audit). */
export async function adminRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAdmin);

  // ── Branding (Milestone 4) ──
  app.put('/api/admin/branding', async (req) => {
    const patch = brandingUpdateSchema.parse(req.body);
    const branding = await updateBranding(patch);
    await recordAudit({
      userId: req.currentUser!.id,
      action: 'branding.update',
      detail: patch,
    });
    return branding;
  });

  // ── Rspamd controller status ──
  app.get('/api/admin/spam/status', async (): Promise<RspamdStatus> => getStatus());

  app.get('/api/admin/spam/graph', async (req, reply) => {
    const query = graphQuery.safeParse(req.query);
    if (!query.success) return reply.badRequest('type must be day, week, month or year');
    return getThroughput(query.data.type) satisfies Promise<RspamdThroughput>;
  });

  app.get('/api/admin/spam/counters', async (): Promise<RspamdCounters> => getCounters());

  app.get('/api/admin/spam/history', async (req, reply) => {
    const query = historyQuery.safeParse(req.query);
    if (!query.success) return reply.badRequest('limit must be between 1 and 200');
    return getHistory(query.data.limit) satisfies Promise<RspamdHistory>;
  });

  // ── Audit log ──
  app.get('/api/admin/audit', async (): Promise<AuditList> => {
    return { entries: await listAudit(200) };
  });
}
