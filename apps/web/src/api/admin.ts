import type {
  AuditList,
  Branding,
  BrandingUpdate,
  RspamdCounters,
  RspamdGraphType,
  RspamdHistory,
  RspamdRejectedPage,
  RspamdStatus,
  RspamdThroughput,
} from '@jmail/shared';
import { apiGet, apiSend } from './client';

export const updateBranding = (patch: BrandingUpdate) =>
  apiSend<Branding>('PUT', '/api/admin/branding', patch);

export const getRspamdStatus = () => apiGet<RspamdStatus>('/api/admin/spam/status');

export const getRspamdThroughput = (type: RspamdGraphType) =>
  apiGet<RspamdThroughput>(`/api/admin/spam/graph?type=${type}`);

export const getRspamdCounters = () => apiGet<RspamdCounters>('/api/admin/spam/counters');

export const getRspamdHistory = (limit = 50) =>
  apiGet<RspamdHistory>(`/api/admin/spam/history?limit=${limit}`);

export const getRspamdRejected = (page: number, pageSize = 50) =>
  apiGet<RspamdRejectedPage>(`/api/admin/spam/rejected?page=${page}&pageSize=${pageSize}`);

export const getAudit = () => apiGet<AuditList>('/api/admin/audit');
