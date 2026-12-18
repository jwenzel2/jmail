import type { NotificationSound, NotificationSoundList } from '@jmail/shared';
import { apiGet, apiSend } from './client';

export const listSounds = () => apiGet<NotificationSoundList>('/api/sounds');

export const uploadSound = (name: string, contentBase64: string) =>
  apiSend<NotificationSound>('POST', '/api/sounds', { name, contentBase64 });

export const deleteSound = (id: string) =>
  apiSend<{ ok: boolean }>('DELETE', `/api/sounds/${encodeURIComponent(id)}`);

export const soundUrl = (id: string) => `/api/sounds/${encodeURIComponent(id)}`;
