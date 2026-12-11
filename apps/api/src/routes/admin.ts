import { brandingUpdateSchema, type AuditList, type RspamdStatus } from '@jmail/shared';
import type { FastifyInstance } from 'fastify';
import { requireAdmin } from '../plugins/guards.js';
import { listAudit, recordAudit } from '../repositories/audit.js';
import { updateBranding } from '../repositories/branding.js';
import { getStatus } from '../services/rspamd.js';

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

  // ── Audit log ──
  app.get('/api/admin/audit', async (): Promise<AuditList> => {
    return { entries: await listAudit(200) };
  });
}
