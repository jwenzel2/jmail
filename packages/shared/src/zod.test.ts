import { describe, expect, it } from 'vitest';
import { brandingUpdateSchema } from './branding.js';
import { contactUpdateSchema } from './contacts.js';
import { mailAccountUpdateSchema } from './mobile.js';

// Partial updates must not fill in defaults for keys the client left out, or an
// update would overwrite stored values (zod 4's .partial() keeps defaults).
describe('update schemas leave omitted fields absent', () => {
  it('contacts', () => {
    expect(contactUpdateSchema.parse({ favorite: true })).toEqual({ favorite: true });
  });

  it('branding', () => {
    expect(brandingUpdateSchema.parse({ appName: 'Mail' })).toEqual({ appName: 'Mail' });
  });

  it('mail accounts', () => {
    expect(mailAccountUpdateSchema.parse({ enabled: false })).toEqual({ enabled: false });
  });

  it('still fills defaults inside a provided nested object', () => {
    const parsed = mailAccountUpdateSchema.parse({ settings: { signature: 'hi' } });
    expect(parsed.settings).toMatchObject({ signature: 'hi', notifications: true });
  });
});
