import {
  DEFAULT_USER_PREFS,
  MAX_SOUND_BYTES,
  MAX_SOUNDS_PER_USER,
  soundUploadSchema,
  type NotificationSoundList,
} from '@jmail/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../plugins/guards.js';
import { getPrefs, updatePrefs } from '../repositories/prefs.js';
import {
  countSounds,
  createSound,
  deleteSound,
  getSoundData,
  listSounds,
} from '../repositories/sounds.js';
import { sniffAudio } from '../services/audioSniff.js';

const idParams = z.object({ id: z.string().uuid() });

/** The signed-in user's uploaded notification sounds. */
export async function soundRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAuth);

  app.get(
    '/api/sounds',
    async (req): Promise<NotificationSoundList> => ({
      sounds: await listSounds(req.currentUser!.id),
    }),
  );

  app.post('/api/sounds', { bodyLimit: MAX_SOUND_BYTES * 2 }, async (req, reply) => {
    const userId = req.currentUser!.id;
    const parsed = soundUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_sound', message: 'Invalid upload.' });
    }
    const data = Buffer.from(parsed.data.contentBase64, 'base64');
    if (data.length === 0 || data.length > MAX_SOUND_BYTES) {
      return reply.code(413).send({
        error: 'sound_too_large',
        message: `Sounds must be smaller than ${MAX_SOUND_BYTES / 1024} KB.`,
      });
    }
    const mimeType = sniffAudio(data);
    if (!mimeType) {
      return reply.code(415).send({
        error: 'unsupported_sound',
        message: 'Use an MP3, OGG, WAV, WebM, M4A or FLAC audio file.',
      });
    }
    if ((await countSounds(userId)) >= MAX_SOUNDS_PER_USER) {
      return reply.code(409).send({
        error: 'too_many_sounds',
        message: `You can keep up to ${MAX_SOUNDS_PER_USER} sounds. Delete one first.`,
      });
    }
    const sound = await createSound(userId, { name: parsed.data.name, mimeType, data });
    return reply.code(201).send(sound);
  });

  app.get('/api/sounds/:id', async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const sound = await getSoundData(req.currentUser!.id, id);
    if (!sound) return reply.notFound('sound not found');
    return reply
      .header('content-type', sound.mimeType)
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', 'inline')
      .send(sound.data);
  });

  app.delete('/api/sounds/:id', async (req, reply) => {
    const userId = req.currentUser!.id;
    const { id } = idParams.parse(req.params);
    if (!(await deleteSound(userId, id))) return reply.notFound('sound not found');
    // Anything that pointed at the deleted sound falls back to its default.
    const { newMail, reminder } = (await getPrefs(userId)).notifications;
    const defaults = DEFAULT_USER_PREFS.notifications;
    if (newMail.soundId === id || reminder.soundId === id) {
      await updatePrefs(userId, {
        notifications: {
          ...(newMail.soundId === id ? { newMail: { soundId: defaults.newMail.soundId } } : {}),
          ...(reminder.soundId === id ? { reminder: { soundId: defaults.reminder.soundId } } : {}),
        },
      });
    }
    return { ok: true };
  });
}
