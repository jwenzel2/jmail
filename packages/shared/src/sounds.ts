import { z } from 'zod';

/** Largest notification sound a user may upload. */
export const MAX_SOUND_BYTES = 512 * 1024;
/** Most uploaded sounds a user may keep. */
export const MAX_SOUNDS_PER_USER = 10;

/** Audio formats accepted for upload (detected from the file's bytes). */
export const SOUND_MIME_TYPES = [
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/mp4',
  'audio/flac',
] as const;
export type SoundMimeType = (typeof SOUND_MIME_TYPES)[number];

export const notificationSoundSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  mimeType: z.enum(SOUND_MIME_TYPES),
  size: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
});
export type NotificationSound = z.infer<typeof notificationSoundSchema>;

export const notificationSoundListSchema = z.object({
  sounds: z.array(notificationSoundSchema),
});
export type NotificationSoundList = z.infer<typeof notificationSoundListSchema>;

export const soundUploadSchema = z.object({
  name: z.string().trim().min(1).max(100),
  /** Base64 file content; size is checked after decoding. */
  contentBase64: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_SOUND_BYTES * 4) / 3) + 4),
});
export type SoundUpload = z.infer<typeof soundUploadSchema>;
