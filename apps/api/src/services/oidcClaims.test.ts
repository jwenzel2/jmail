import { describe, expect, it } from 'vitest';
import { userFromClaims } from './oidcClaims.js';

describe('userFromClaims', () => {
  it.each([
    [true, true],
    ['true', true],
    [['admin'], true],
    [false, false],
    ['false', false],
    ['', false],
    [[], false],
    [undefined, false],
  ])('maps an admin claim of %j to %s', (value, expected) => {
    expect(userFromClaims({ sub: 's', jmail_admin: value }, 'jmail_admin').isAdmin).toBe(expected);
  });

  it('grants no admin rights when no claim is configured', () => {
    expect(userFromClaims({ sub: 's', jmail_admin: true }, undefined).isAdmin).toBe(false);
  });

  it('falls back from email to username to subject', () => {
    const base = { sub: 's', preferred_username: 'u@example.org' };
    expect(userFromClaims({ ...base, email: 'e@example.org' }, undefined).email).toBe(
      'e@example.org',
    );
    expect(userFromClaims(base, undefined).email).toBe('u@example.org');
    expect(userFromClaims({ sub: 's' }, undefined).email).toBe('s@unknown.invalid');
  });
});
