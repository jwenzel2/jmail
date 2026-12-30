import type { UpsertUserInput } from '../repositories/users.js';

/** Derives admin status from a configurable claim (boolean, string, or array). */
function deriveIsAdmin(claims: Record<string, unknown>, adminClaim: string | undefined): boolean {
  if (!adminClaim) return false;
  const value = claims[adminClaim];
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > 0 && value !== 'false';
  return false;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Maps ID token claims to the user record. Browser and mobile logins update the
 * same row, so both must use this: a login that got admin status wrong would
 * change it for the user's other sessions too.
 */
export function userFromClaims(
  claims: Record<string, unknown> & { sub: string },
  adminClaim: string | undefined,
): UpsertUserInput {
  return {
    sub: claims.sub,
    email:
      asString(claims.email) ??
      asString(claims.preferred_username) ??
      `${claims.sub}@unknown.invalid`,
    displayName: asString(claims.name),
    isAdmin: deriveIsAdmin(claims, adminClaim),
  };
}
