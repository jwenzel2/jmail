import { z } from 'zod';

/**
 * Rspamd actions in the order the controller reports them (`/stat` keys and
 * the series order of `/graph`).
 */
export const RSPAMD_ACTIONS = [
  'reject',
  'soft reject',
  'rewrite subject',
  'add header',
  'greylist',
  'no action',
] as const;
export const rspamdActionSchema = z.enum(RSPAMD_ACTIONS);
export type RspamdAction = z.infer<typeof rspamdActionSchema>;

const count = z.number().int().nonnegative();

/** Every controller-backed response says whether it could be fetched. */
const controllerResult = {
  /** Whether jmail is configured to talk to an Rspamd controller at all. */
  configured: z.boolean(),
  /** Whether the controller answered successfully. */
  reachable: z.boolean(),
  /** Error detail when the controller could not be reached. */
  error: z.string().nullable(),
};

/** Summary of the Rspamd controller's `/stat` output, shown on the admin page. */
export const rspamdStatusSchema = z.object({
  ...controllerResult,
  version: z.string().nullable(),
  scanned: z.number().int().nonnegative().nullable(),
  learned: z.number().int().nonnegative().nullable(),
  /** Messages learned into the Bayes spam / ham statfiles. */
  learnedSpam: z.number().int().nonnegative().nullable(),
  learnedHam: z.number().int().nonnegative().nullable(),
  /** Seconds since the Rspamd process started. */
  uptime: count.nullable(),
  /** Scanned messages that scored as spam / ham. */
  spamCount: count.nullable(),
  hamCount: count.nullable(),
  connections: count.nullable(),
  controlConnections: count.nullable(),
  /** Scanned messages per action since start (missing actions are 0). */
  actions: z.record(rspamdActionSchema, count).nullable(),
  /** Mean scan time in milliseconds over the recent scans Rspamd keeps. */
  avgScanTimeMs: z.number().nonnegative().nullable(),
  statfiles: z.array(
    z.object({
      symbol: z.string(),
      type: z.string().nullable(),
      learned: count.nullable(),
      users: count.nullable(),
    }),
  ),
});
export type RspamdStatus = z.infer<typeof rspamdStatusSchema>;

/** Throughput windows offered by the controller's `/graph`. */
export const rspamdGraphTypeSchema = z.enum(['day', 'week', 'month', 'year']);
export type RspamdGraphType = z.infer<typeof rspamdGraphTypeSchema>;

/** Message rate per action over time, in messages per minute. */
export const rspamdThroughputSchema = z.object({
  ...controllerResult,
  type: rspamdGraphTypeSchema,
  points: z.array(
    z.object({
      /** Unix time in milliseconds. */
      t: z.number(),
      rates: z.record(rspamdActionSchema, z.number().nonnegative().nullable()),
    }),
  ),
});
export type RspamdThroughput = z.infer<typeof rspamdThroughputSchema>;

/** Symbols that fired most often since Rspamd started. */
export const rspamdCountersSchema = z.object({
  ...controllerResult,
  symbols: z.array(
    z.object({
      symbol: z.string(),
      weight: z.number(),
      hits: count,
      /** Average evaluation time in milliseconds, when reported. */
      timeMs: z.number().nonnegative().nullable(),
    }),
  ),
});
export type RspamdCounters = z.infer<typeof rspamdCountersSchema>;

export const rspamdHistoryRowSchema = z.object({
  time: z.string().datetime(),
  messageId: z.string().nullable(),
  ip: z.string().nullable(),
  sender: z.string().nullable(),
  recipients: z.array(z.string()),
  subject: z.string().nullable(),
  user: z.string().nullable(),
  action: z.string(),
  score: z.number().nullable(),
  requiredScore: z.number().nullable(),
  size: count.nullable(),
  scanTimeMs: z.number().nonnegative().nullable(),
  /** Symbol names, highest score first. */
  symbols: z.array(z.string()),
});
export type RspamdHistoryRow = z.infer<typeof rspamdHistoryRowSchema>;

/** Recently scanned messages, newest first. */
export const rspamdHistorySchema = z.object({
  ...controllerResult,
  rows: z.array(rspamdHistoryRowSchema),
});
export type RspamdHistory = z.infer<typeof rspamdHistorySchema>;

/** One page of rejected messages from the controller's history, newest first. */
export const rspamdRejectedPageSchema = z.object({
  ...controllerResult,
  rows: z.array(rspamdHistoryRowSchema),
  /** Rejected messages in the controller's history (all pages). */
  total: count,
  /** 1-based page actually returned (clamped to `pageCount`). */
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  /** At least 1, even when there are no rows. */
  pageCount: z.number().int().positive(),
});
export type RspamdRejectedPage = z.infer<typeof rspamdRejectedPageSchema>;

/** Result of a spam/ham report: the move always happens; learning is best-effort. */
export const spamReportResultSchema = z.object({
  ok: z.literal(true),
  /** Messages Rspamd accepted for learning (including ones it had already learned). */
  learned: z.number().int().nonnegative(),
  /** Messages Rspamd could not learn (controller down, rejected, etc.). */
  failed: z.number().int().nonnegative(),
  /** False when no Rspamd controller is configured, so nothing was sent. */
  rspamdConfigured: z.boolean(),
});
export type SpamReportResult = z.infer<typeof spamReportResultSchema>;
