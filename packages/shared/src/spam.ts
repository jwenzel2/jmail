import { z } from 'zod';

/** Summary of the Rspamd controller's `/stat` output, shown on the admin page. */
export const rspamdStatusSchema = z.object({
  /** Whether jmail is configured to talk to an Rspamd controller at all. */
  configured: z.boolean(),
  /** Whether the controller answered `/stat` successfully. */
  reachable: z.boolean(),
  /** Error detail when the controller could not be reached. */
  error: z.string().nullable(),
  version: z.string().nullable(),
  scanned: z.number().int().nonnegative().nullable(),
  learned: z.number().int().nonnegative().nullable(),
  /** Messages learned into the Bayes spam / ham statfiles. */
  learnedSpam: z.number().int().nonnegative().nullable(),
  learnedHam: z.number().int().nonnegative().nullable(),
});
export type RspamdStatus = z.infer<typeof rspamdStatusSchema>;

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
