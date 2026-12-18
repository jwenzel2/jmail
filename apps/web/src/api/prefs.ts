import type { UserPrefs, UserPrefsPatch } from '@jmail/shared';
import { apiGet, apiSend } from './client';

export const getPrefs = () => apiGet<UserPrefs>('/api/prefs');

export const updatePrefs = (patch: UserPrefsPatch) =>
  apiSend<UserPrefs>('PATCH', '/api/prefs', patch);
