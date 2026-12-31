import type { PgpKey, PgpKeyInput, PgpKeyList } from '@jmail/shared';
import { apiGet, apiSend } from './client';

export const getPgpKeys = () => apiGet<PgpKeyList>('/api/pgp/keys');

export const savePgpKey = (fingerprint: string, input: PgpKeyInput) =>
  apiSend<PgpKey>('PUT', `/api/pgp/keys/${fingerprint}`, input);

export const deletePgpKey = (fingerprint: string) =>
  apiSend<{ ok: boolean }>('DELETE', `/api/pgp/keys/${fingerprint}`);
