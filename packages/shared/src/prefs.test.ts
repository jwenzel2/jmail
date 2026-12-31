import { describe, expect, it } from 'vitest';
import {
  DEFAULT_USER_PREFS,
  mergePrefs,
  parsePrefs,
  userPrefsPatchSchema,
  userPrefsSchema,
} from './prefs.js';

describe('user prefs', () => {
  it('fills every section from an empty document', () => {
    const prefs = userPrefsSchema.parse({});
    expect(prefs.mailbox.pageSize).toBe(50);
    expect(prefs.reading.remoteImages).toBe('block');
    expect(prefs.appearance.timeFormat).toBe('12h');
    expect(prefs.notifications.newMail.soundId).toBe('builtin:chime');
    expect(prefs.notifications.reminder.volume).toBe(0.7);
  });

  it('fills missing keys inside a stored section', () => {
    const prefs = parsePrefs({ mailbox: { pageSize: 100 } });
    expect(prefs.mailbox.pageSize).toBe(100);
    expect(prefs.mailbox.defaultSort).toBe('dateDesc');
  });

  it('falls back per section when stored data is invalid', () => {
    const prefs = parsePrefs({ mailbox: { pageSize: 7 }, compose: { signature: 'hi' } });
    expect(prefs.mailbox).toEqual(DEFAULT_USER_PREFS.mailbox);
    expect(prefs.compose.signature).toBe('hi');
  });

  it('keeps omitted patch keys absent (no defaults)', () => {
    const patch = userPrefsPatchSchema.parse({ reading: { readingPane: 'off' } });
    expect(patch).toEqual({ reading: { readingPane: 'off' } });
  });

  it('rejects unknown keys and invalid values in a patch', () => {
    expect(() => userPrefsPatchSchema.parse({ bogus: 1 })).toThrow();
    expect(() => userPrefsPatchSchema.parse({ mailbox: { pageSize: 13 } })).toThrow();
    expect(() =>
      userPrefsPatchSchema.parse({ notifications: { newMail: { soundId: '../etc' } } }),
    ).toThrow();
  });

  it('deep-merges a patch into stored prefs', () => {
    const stored = { notifications: { newMail: { volume: 0.2 } }, compose: { signature: 'x' } };
    const next = mergePrefs(stored, { notifications: { newMail: { enabled: false } } });
    expect(next.notifications.newMail).toEqual({
      enabled: false,
      soundId: 'builtin:chime',
      volume: 0.2,
    });
    expect(next.compose.signature).toBe('x');
  });

  it('replaces the personal dictionary as a whole, so words can be removed', () => {
    const stored = { compose: { dictionary: ['jmail', 'Dovecot'] } };
    const next = mergePrefs(stored, { compose: { dictionary: ['Dovecot'] } });
    expect(next.compose.dictionary).toEqual(['Dovecot']);
  });

  it('allows clearing the default reminder with null', () => {
    const next = mergePrefs({}, { notifications: { defaultReminderMinutes: null } });
    expect(next.notifications.defaultReminderMinutes).toBeNull();
  });
});
