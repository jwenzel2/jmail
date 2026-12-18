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

  app.get('/api/admin/spam/graph', async (req): Promise<RspamdThroughput> => {
    const { type } = z.object({ type: rspamdGraphTypeSchema.default('day') }).parse(req.query);
    return getThroughput(type);
  });

  app.get('/api/admin/spam/counters', async (): Promise<RspamdCounters> => getCounters());

  app.get('/api/admin/spam/history', async (req): Promise<RspamdHistory> => {
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(200).default(50) })
      .parse(req.query);
    return getHistory(limit);
  });

  // ── Audit log ──
  app.get('/api/admin/audit', async (): Promise<AuditList> => {
    return { entries: await listAudit(200) };
  });
}
