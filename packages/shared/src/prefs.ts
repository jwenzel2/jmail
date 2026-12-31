import { z } from 'zod';
import { messageListSortSchema } from './mail.js';
import { pgpPrefsSchema } from './pgp.js';

/**
 * Per-user preferences, stored server-side as one JSON document in
 * `user_prefs.prefs`. Every field has a default and every section prefaults to
 * `{}`, so parsing a stored document that predates a field (or an empty one)
 * yields a complete object — new settings need no migration.
 */

export const MAIL_PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
export type MailPageSize = (typeof MAIL_PAGE_SIZE_OPTIONS)[number];

/** Delays (seconds) for marking a displayed message as read; -1 means never. */
export const MARK_READ_DELAY_OPTIONS = [0, 3, 5, 10, -1] as const;

/** Reminder offsets (minutes before start) offered in the event editor. */
export const REMINDER_MINUTES_OPTIONS = [0, 5, 10, 15, 30, 60, 120, 1440, 10080] as const;
/** Upper bound for a reminder offset: four weeks. */
export const MAX_REMINDER_MINUTES = 40320;

/** `builtin:<name>` for a synthesized sound, or the uuid of an uploaded one. */
export const BUILTIN_SOUNDS = ['chime', 'ding', 'pop', 'bell'] as const;
export type BuiltinSound = (typeof BUILTIN_SOUNDS)[number];
export const soundIdSchema = z
  .string()
  .regex(
    /^(builtin:[a-z]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,
    'Invalid sound id',
  );

const soundPrefSchema = (soundId: string) =>
  z.object({
    enabled: z.boolean().default(true),
    soundId: soundIdSchema.default(soundId),
    /** 0–1 */
    volume: z.number().min(0).max(1).default(0.7),
  });

export const appearancePrefsSchema = z.object({
  colorScheme: z.enum(['light', 'dark', 'auto']).default('auto'),
  /** `auto` follows the browser locale. */
  timeFormat: z.enum(['auto', '12h', '24h']).default('12h'),
  /** `locale` follows the browser locale; the others are fixed numeric orders. */
  dateFormat: z.enum(['locale', 'iso', 'dmy', 'mdy']).default('locale'),
  /** First day of the week: 0 = Sunday, 1 = Monday, 6 = Saturday. */
  weekStart: z.union([z.literal(0), z.literal(1), z.literal(6)]).default(0),
});

export const readingPrefsSchema = z.object({
  remoteImages: z.enum(['block', 'always']).default('block'),
  markReadDelaySec: z
    .number()
    .int()
    .refine((v) => (MARK_READ_DELAY_OPTIONS as readonly number[]).includes(v))
    .default(0),
  readingPane: z.enum(['right', 'off']).default('right'),
});

export const mailboxPrefsSchema = z.object({
  pageSize: z
    .number()
    .int()
    .refine((v) => (MAIL_PAGE_SIZE_OPTIONS as readonly number[]).includes(v))
    .default(50),
  defaultSort: messageListSortSchema.default('dateDesc'),
  /** Group messages into conversations in date-sorted lists. */
  conversations: z.boolean().default(true),
  confirmDelete: z.boolean().default(false),
  emptyTrashOnLogout: z.boolean().default(false),
});

export const MAX_DICTIONARY_WORDS = 5000;
export const MAX_DICTIONARY_WORD_LENGTH = 64;

export const composePrefsSchema = z.object({
  /** Name shown in From; empty means the name from the identity provider. */
  displayName: z.string().trim().max(200).default(''),
  signature: z.string().max(10000).default(''),
  signatureOnReply: z.boolean().default(true),
  /** Where the reply text goes relative to the quoted original. */
  replyPosition: z.enum(['above', 'below']).default('above'),
  /** Formatted signature; empty means use the plain `signature`. */
  signatureHtml: z.string().max(50000).default(''),
  /** Whether new messages start as formatted (HTML) or plain text. */
  format: z.enum(['html', 'text']).default('html'),
  /** Seconds a sent message can still be undone; 0 sends immediately. */
  undoSendSeconds: z
    .union([z.literal(0), z.literal(5), z.literal(10), z.literal(20), z.literal(30)])
    .default(5),
  /**
   * `auto` uses the built-in dictionary matching an English browser, and the
   * browser's own checker for other languages.
   */
  spellcheck: z.enum(['auto', 'en-US', 'en-GB', 'browser', 'off']).default('auto'),
  /** Personal dictionary: words never marked as misspelled. */
  dictionary: z
    .array(z.string().trim().min(1).max(MAX_DICTIONARY_WORD_LENGTH))
    .max(MAX_DICTIONARY_WORDS)
    .default([]),
});

export const notificationPrefsSchema = z.object({
  newMail: soundPrefSchema('builtin:chime').prefault({}),
  reminder: soundPrefSchema('builtin:bell').prefault({}),
  /** Show OS notifications (requires browser permission). */
  desktop: z.boolean().default(false),
  /** Reminder preselected for new calendar events; null = none. */
  defaultReminderMinutes: z.number().int().min(0).max(MAX_REMINDER_MINUTES).nullable().default(15),
});

export const userPrefsSchema = z.object({
  appearance: appearancePrefsSchema.prefault({}),
  reading: readingPrefsSchema.prefault({}),
  mailbox: mailboxPrefsSchema.prefault({}),
  compose: composePrefsSchema.prefault({}),
  notifications: notificationPrefsSchema.prefault({}),
  pgp: pgpPrefsSchema.prefault({}),
});
export type UserPrefs = z.infer<typeof userPrefsSchema>;

export const DEFAULT_USER_PREFS: UserPrefs = userPrefsSchema.parse({});

/** Removes defaults/prefaults so omitted keys stay omitted in a patch. */
function strip(field: z.ZodType): z.ZodType {
  return field instanceof z.ZodDefault || field instanceof z.ZodPrefault
    ? (field.unwrap() as z.ZodType)
    : field;
}

function deepPatch(schema: z.ZodObject): z.ZodObject {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(schema.shape) as [string, z.ZodType][]) {
    const inner = strip(field);
    shape[key] = (inner instanceof z.ZodObject ? deepPatch(inner) : inner).optional();
  }
  return z.object(shape).strict();
}

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};
export type UserPrefsPatch = DeepPartial<UserPrefs>;

/** A deep-partial update; unknown keys are rejected. */
export const userPrefsPatchSchema = deepPatch(userPrefsSchema) as unknown as z.ZodType<
  UserPrefsPatch,
  UserPrefsPatch
>;

/** Applies a patch to stored prefs and re-validates the result. */
export function mergePrefs(current: unknown, patch: UserPrefsPatch): UserPrefs {
  const merge = (base: unknown, over: unknown): unknown => {
    if (
      over &&
      typeof over === 'object' &&
      !Array.isArray(over) &&
      base &&
      typeof base === 'object' &&
      !Array.isArray(base)
    ) {
      const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
      for (const [k, v] of Object.entries(over)) {
        if (v !== undefined) out[k] = merge(out[k], v);
      }
      return out;
    }
    return over === undefined ? base : over;
  };
  return userPrefsSchema.parse(merge(parsePrefs(current), patch));
}

/**
 * Parses stored prefs leniently: a section that fails validation (e.g. an
 * option that was later removed) falls back to its defaults instead of
 * breaking the whole document.
 */
export function parsePrefs(stored: unknown): UserPrefs {
  const full = userPrefsSchema.safeParse(stored ?? {});
  if (full.success) return full.data;
  const source = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(userPrefsSchema.shape) as [string, z.ZodType][]) {
    const section = field.safeParse(source[key]);
    out[key] = section.success ? section.data : field.parse(undefined);
  }
  return userPrefsSchema.parse(out);
}
