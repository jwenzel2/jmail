import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

// Load .env from the repo root (two levels up from apps/api when running via tsx/node).
loadDotenv({ path: new URL('../../../.env', import.meta.url).pathname, quiet: true });

const bool = (def: boolean) =>
  z
    .enum(['true', 'false'])
    .default(def ? 'true' : 'false')
    .transform((v) => v === 'true');

const csv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

/**
 * Whether a postgres URL parses as intended. An unencoded "/", "?" or "#" in
 * the password ends the host part early, so the driver would look up a piece
 * of the password as a hostname; the real "@host" is then left further along.
 */
export function isWellFormedPostgresUrl(value: string): boolean {
  if (!/^postgres(?:ql)?:\/\/[^/?#]*(?:[/?][^@#]*)?$/.test(value)) return false;
  // "user:pw@/db?host=/run/postgresql" (a local socket) is fine for pg.
  return URL.canParse(value.replace('@/', '@localhost/'));
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_HOST: z.string().default('127.0.0.1'),
    API_PORT: z.coerce.number().int().positive().default(4000),
    PUBLIC_URL: z.string().url().default('http://localhost:5173'),
    CORS_ORIGINS: csv,

    DATABASE_URL: z
      .string()
      .regex(
        /^(postgres(?:ql)?|mariadb):\/\//,
        'Use a postgres://, postgresql:// or mariadb:// connection URL',
      ),

    // Mail server's alias database (public.aliases, read by Postfix). When unset,
    // alias management is hidden. Always PostgreSQL, whatever DATABASE_URL uses.
    ALIASES_DATABASE_URL: z
      .string()
      .refine(
        isWellFormedPostgresUrl,
        'Use a postgres:// URL, with special characters in the password percent-encoded (# is %23, / is %2F, ? is %3F, @ is %40, % is %25)',
      )
      .optional(),
    // Domains users may create aliases in.
    ALIAS_DOMAINS: csv.transform((v) => v.map((d) => d.toLowerCase())),
    // Extra addresses (or local parts, for every domain) users can't claim.
    ALIAS_RESERVED: csv.transform((v) => v.map((a) => a.toLowerCase())),

    SESSION_SECRET: z.string().min(16),
    TOKEN_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'TOKEN_ENCRYPTION_KEY must be 64 hex chars (32 bytes)'),

    // OIDC (wired up in Milestone 1).
    OIDC_ISSUER_URL: z.string().url().optional(),
    OIDC_CLIENT_ID: z.string().optional(),
    OIDC_CLIENT_SECRET: z.string().optional(),
    OIDC_REDIRECT_URI: z.string().url().optional(),
    OIDC_SCOPES: z.string().default('openid profile email offline_access'),
    OIDC_ADMIN_CLAIM: z.string().optional(),

    // Mail servers (Milestone 2).
    IMAP_HOST: z.string().optional(),
    IMAP_PORT: z.coerce.number().int().positive().default(993),
    IMAP_SECURE: bool(true),
    // Set to false in dev to accept self-signed mail-server certificates.
    IMAP_TLS_REJECT_UNAUTHORIZED: bool(true),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: bool(false),
    SMTP_TLS_REJECT_UNAUTHORIZED: bool(true),

    // Rspamd controller (worker-controller, e.g. http://127.0.0.1:11334). When
    // unset, "Report spam" / "Not spam" only move messages and nothing is learned.
    RSPAMD_CONTROLLER_URL: z.string().url().optional(),
    // Controller `enable_password` (required for /learnspam and /learnham unless
    // the API host is listed in the controller's secure_ip).
    RSPAMD_PASSWORD: z.string().optional(),

    // Firebase Cloud Messaging (mobile push). When unset, push is disabled.
    FCM_PROJECT_ID: z.string().optional(),
    FCM_SERVICE_ACCOUNT_FILE: z.string().default('./secrets/fcm-service-account.json'),
  })
  .refine((env) => !env.ALIASES_DATABASE_URL || env.ALIAS_DOMAINS.length > 0, {
    path: ['ALIAS_DOMAINS'],
    message: 'List the domains users may create aliases in when ALIASES_DATABASE_URL is set',
  });

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues
    .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n');
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

export const config = parsed.data;
export type Config = typeof config;

export const isProd = config.NODE_ENV === 'production';
