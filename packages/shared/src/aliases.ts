import { z } from 'zod';

/** Most aliases a user can add for themselves; admins are not limited. */
export const MAX_ALIASES_PER_USER = 50;

/** A row of the mail server's alias table: mail to `source` goes to `destination`. */
export const aliasSchema = z.object({
  /** BIGINT in the database, so it travels as a string. */
  id: z.string(),
  source: z.string(),
  destination: z.string(),
  enabled: z.boolean(),
  createdAt: z.string().datetime(),
});
export type Alias = z.infer<typeof aliasSchema>;

const address = z.string().trim().toLowerCase().max(320);

/**
 * An address users may pick for themselves. Deliberately narrower than what
 * mail allows: "+" is left out because bob+news@ is bob's own subaddress.
 */
export const userAliasInputSchema = z.object({
  source: address.regex(
    /^(?=[^@]{1,64}@)[a-z0-9]+(?:[._-][a-z0-9]+)*@[a-z0-9.-]+$/,
    'Use letters, numbers, and single dots, dashes or underscores between them',
  ),
});
export type UserAliasInput = z.infer<typeof userAliasInputSchema>;

export const userAliasUpdateSchema = z.object({ enabled: z.boolean() });
export type UserAliasUpdate = z.infer<typeof userAliasUpdateSchema>;

const adminSource = address.refine(
  (v) =>
    z
      .string()
      .email()
      .safeParse(v.startsWith('@') ? `any${v}` : v).success,
  'Enter an email address, or @domain for a catch-all',
);
const adminDestination = z.string().trim().max(320).email('Enter a valid destination address');

export const adminAliasInputSchema = z.object({
  source: adminSource,
  destination: adminDestination,
  enabled: z.boolean(),
});
export type AdminAliasInput = z.infer<typeof adminAliasInputSchema>;

export const adminAliasUpdateSchema = adminAliasInputSchema
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to update');
export type AdminAliasUpdate = z.infer<typeof adminAliasUpdateSchema>;

/** `available` is false when the server has no alias database configured. */
export interface UserAliasList {
  available: boolean;
  /** Domains the user may create aliases in. */
  domains: string[];
  aliases: Alias[];
}

export interface AdminAliasList {
  available: boolean;
  aliases: Alias[];
}
