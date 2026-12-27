import { describe, expect, it } from 'vitest';
import { adminAliasInputSchema, adminAliasUpdateSchema, userAliasInputSchema } from './aliases.js';

const userOk = (source: string) => userAliasInputSchema.safeParse({ source }).success;

describe('user alias addresses', () => {
  it('lowercases, because Postfix looks up lower(address)', () => {
    expect(userAliasInputSchema.parse({ source: ' Shop.Alice@Example.org ' }).source).toBe(
      'shop.alice@example.org',
    );
  });

  it.each([
    '@example.org',
    'alice',
    'bob+news@example.org',
    '.a@example.org',
    'a..b@example.org',
    'a@b@example.org',
    'a b@example.org',
    'a,b@example.org',
    "a'b@example.org",
    `${'a'.repeat(65)}@example.org`,
  ])('rejects %s', (source) => expect(userOk(source)).toBe(false));

  it('accepts a 64-character local part', () =>
    expect(userOk(`${'a'.repeat(64)}@example.org`)).toBe(true));
});

describe('admin aliases', () => {
  const input = { destination: 'alice@example.org', enabled: true };
  it('allows catch-alls but not malformed sources', () => {
    expect(adminAliasInputSchema.safeParse({ ...input, source: '@example.org' }).success).toBe(
      true,
    );
    expect(adminAliasInputSchema.safeParse({ ...input, source: '@' }).success).toBe(false);
    expect(adminAliasInputSchema.safeParse({ ...input, source: 'sales' }).success).toBe(false);
  });

  it('accepts partial updates but not empty ones', () => {
    expect(adminAliasUpdateSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(adminAliasUpdateSchema.safeParse({}).success).toBe(false);
  });
});
