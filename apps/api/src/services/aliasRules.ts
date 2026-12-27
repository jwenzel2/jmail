/**
 * Role addresses that users can't claim. Some carry authority beyond mail:
 * certificate authorities accept admin@, administrator@, webmaster@,
 * hostmaster@ and postmaster@ as proof of control over a domain.
 */
const ROLE_ADDRESSES = new Set([
  'abuse',
  'admin',
  'administrator',
  'hostmaster',
  'mailer-daemon',
  'noc',
  'postmaster',
  'root',
  'security',
  'webmaster',
]);

/**
 * Why a user may not claim `source` (already normalized to lowercase), or null.
 * Whether somebody else already uses the address is checked separately.
 */
export function aliasRefusal(
  source: string,
  rules: { domains: string[]; reserved: string[] },
): string | null {
  const at = source.lastIndexOf('@');
  const local = source.slice(0, at);
  if (!rules.domains.includes(source.slice(at + 1))) {
    return `Aliases must end in ${rules.domains.map((d) => `@${d}`).join(' or ')}`;
  }
  if (
    ROLE_ADDRESSES.has(local) ||
    rules.reserved.includes(local) ||
    rules.reserved.includes(source)
  ) {
    return 'That address is reserved. Ask an administrator if you need it.';
  }
  return null;
}
