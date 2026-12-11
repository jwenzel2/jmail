import type { AuditList, Branding, BrandingUpdate, RspamdStatus } from '@jmail/shared';
import { apiGet, apiSend } from './client';

export const updateBranding = (patch: BrandingUpdate) =>
  apiSend<Branding>('PUT', '/api/admin/branding', patch);

export const getRspamdStatus = () => apiGet<RspamdStatus>('/api/admin/spam/status');

export const getAudit = () => apiGet<AuditList>('/api/admin/audit');
