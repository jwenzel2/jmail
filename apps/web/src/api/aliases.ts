import type {
  AdminAliasInput,
  AdminAliasList,
  AdminAliasUpdate,
  Alias,
  UserAliasList,
} from '@jmail/shared';
import { apiGet, apiSend } from './client';

const path = (base: string, id: string) => `${base}/${encodeURIComponent(id)}`;

export const getMyAliases = () => apiGet<UserAliasList>('/api/aliases');

export const createMyAlias = (source: string) => apiSend<Alias>('POST', '/api/aliases', { source });

export const setMyAliasEnabled = (id: string, enabled: boolean) =>
  apiSend<Alias>('PATCH', path('/api/aliases', id), { enabled });

export const deleteMyAlias = (id: string) =>
  apiSend<{ ok: boolean }>('DELETE', path('/api/aliases', id));

export const getAllAliases = () => apiGet<AdminAliasList>('/api/admin/aliases');

export const createAlias = (input: AdminAliasInput) =>
  apiSend<Alias>('POST', '/api/admin/aliases', input);

export const updateAlias = (id: string, patch: AdminAliasUpdate) =>
  apiSend<Alias>('PATCH', path('/api/admin/aliases', id), patch);

export const deleteAlias = (id: string) =>
  apiSend<{ ok: boolean }>('DELETE', path('/api/admin/aliases', id));
