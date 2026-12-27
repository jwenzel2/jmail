import { expect, it } from 'vitest';
import { aliasRefusal } from './aliasRules.js';

const rules = {
  domains: ['example.org', 'example.net'],
  reserved: ['billing', 'carol@example.org'],
};

it('limits aliases to the configured domains', () => {
  expect(aliasRefusal('shop@example.net', rules)).toBeNull();
  expect(aliasRefusal('shop@gmail.com', rules)).toMatch(/@example\.org or @example\.net/);
  expect(aliasRefusal('shop@sub.example.org', rules)).not.toBeNull();
});

it('refuses role addresses and configured reservations', () => {
  expect(aliasRefusal('postmaster@example.org', rules)).toMatch(/reserved/);
  expect(aliasRefusal('billing@example.net', rules)).toMatch(/reserved/);
  expect(aliasRefusal('carol@example.org', rules)).toMatch(/reserved/);
  expect(aliasRefusal('carol@example.net', rules)).toBeNull();
});
