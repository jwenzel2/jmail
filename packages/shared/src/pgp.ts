import { z } from 'zod';

/** Lower-case hex: 40 digits for v4 keys, 64 for v6. */
export const pgpFingerprintSchema = z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/);

const MAX_KEY_LENGTH = 500_000;
const armored = (type: 'PUBLIC' | 'PRIVATE') =>
  z
    .string()
    .max(MAX_KEY_LENGTH)
    .refine(
      (key) => key.trimStart().startsWith(`-----BEGIN PGP ${type} KEY BLOCK-----`),
      `Expected an armored ${type.toLowerCase()} key`,
    );

export const pgpKeySchema = z.object({
  fingerprint: pgpFingerprintSchema,
  publicKey: armored('PUBLIC'),
  /**
   * Set for the user's own keys. Always encrypted with their passphrase, which
   * never leaves the browser.
   */
  privateKey: armored('PRIVATE').nullable(),
  /** The user has confirmed that the key belongs to its owner. */
  verified: z.boolean(),
  /** Where it came from: a keyserver's URL, "import" or "generated". */
  source: z.string().max(300),
  createdAt: z.string().datetime(),
});
export type PgpKey = z.infer<typeof pgpKeySchema>;

export const pgpKeyListSchema = z.object({ keys: z.array(pgpKeySchema) });
export type PgpKeyList = z.infer<typeof pgpKeyListSchema>;

/** Adds a key or updates parts of one. A private key left out is kept, never cleared. */
export const pgpKeyInputSchema = z.object({
  publicKey: armored('PUBLIC'),
  privateKey: armored('PRIVATE').optional(),
  verified: z.boolean().optional(),
  source: z.string().max(300).optional(),
});
export type PgpKeyInput = z.infer<typeof pgpKeyInputSchema>;

export const MAX_PGP_KEYS = 1000;

/**
 * A message body signed or encrypted by the client (PGP/MIME, RFC 3156). The
 * server adds the message headers around it and must not alter a byte.
 */
export const pgpBodySchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('signed'),
    /** The signed MIME entity: ASCII with CRLF line endings. */
    content: z
      .string()
      .min(1)
      // Looks for a bad character rather than matching the whole, possibly huge, text.
      .refine(
        (text) => !/[^\t\r\n\x20-\x7e]|\r(?!\n)|(?<!\r)\n/.test(text),
        'Signed content must be ASCII with CRLF line endings',
      ),
    signature: z.string().max(100_000).startsWith('-----BEGIN PGP SIGNATURE-----'),
    /** Hash used by the signature, e.g. "sha512". */
    hash: z.string().regex(/^[a-z0-9]{3,20}$/),
  }),
  z.object({
    type: z.literal('encrypted'),
    content: z.string().startsWith('-----BEGIN PGP MESSAGE-----'),
  }),
]);
export type PgpBody = z.infer<typeof pgpBodySchema>;

/** A keyserver address as entered, normalized: hkps:// and bare host names become https://. */
export function normalizeKeyserver(value: string): string | null {
  const trimmed = value.trim();
  const withScheme =
    /^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[^/]*:\d/.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
  // Only encrypted connections: lookups say who the user writes to.
  const match =
    /^(?:https|hkps):\/\/((?:[a-z0-9-]+\.)*[a-z0-9-]+|\[[0-9a-f:]+\])(:\d{1,5})?(\/[^\s?#]*)?$/i.exec(
      withScheme,
    );
  if (!match) return null;
  const [, host = '', port = '', path = ''] = match;
  return `https://${host.toLowerCase()}${port}${path.replace(/\/+$/, '')}`;
}

export const MAX_KEYSERVERS = 10;
export const DEFAULT_KEYSERVERS = [
  { url: 'https://keys.openpgp.org', enabled: true },
  { url: 'https://keyserver.ubuntu.com', enabled: true },
];

export const pgpPrefsSchema = z.object({
  /** What to do with every new message; can be changed for each one. */
  defaultMode: z.enum(['none', 'sign', 'encrypt', 'signEncrypt']).default('none'),
  /** Fingerprint of the own key to use; null means the first usable one. */
  primaryKey: pgpFingerprintSchema.nullable().default(null),
  /** Minutes an unlocked key stays usable; 0 asks every time, -1 until the page is closed. */
  rememberMinutes: z
    .union([z.literal(0), z.literal(5), z.literal(15), z.literal(60), z.literal(-1)])
    .default(15),
  /** Searched in this order. */
  keyservers: z
    .array(
      z.object({
        url: z
          .string()
          .max(300)
          .refine((url) => normalizeKeyserver(url) === url, 'Invalid keyserver address'),
        enabled: z.boolean(),
      }),
    )
    .max(MAX_KEYSERVERS)
    .default(DEFAULT_KEYSERVERS),
});
