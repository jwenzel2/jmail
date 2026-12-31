import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

// Opt in with a migrated test database. Every invocation owns its user and
// removes that user's data (including sessions and contacts) via foreign keys.
it.skipIf(process.env.JMAIL_DB_TEST !== '1')(
  'preserves repository contracts on the configured engine',
  async () => {
    const { pool, closePool } = await import('../db.js');
    const { upsertUser } = await import('./users.js');
    const { createContact, listContacts, updateContact } = await import('./contacts.js');
    const { createSession, getSessionUser } = await import('./sessions.js');
    const { createMobileAuthCode, consumeMobileAuthCode } = await import('./mobileAuth.js');
    const { createEvent, listDueReminders, setReminderState, updateEvent, upsertImportedEvent } =
      await import('./calendar.js');
    const { getPrefs, updatePrefs } = await import('./prefs.js');
    const { countSounds, createSound, deleteSound, getSoundData, listSounds } =
      await import('./sounds.js');
    const { loadThreadIndex, pruneThreadIndexes, saveThreadIndex } =
      await import('./threadIndexes.js');
    const { deletePgpKey, listPgpKeys, savePgpKey } = await import('./pgpKeys.js');
    const sub = randomUUID();
    const email = sub + '@example.org';
    try {
      const user = await upsertUser({ sub, email, displayName: null, isAdmin: false });
      const sid = await createSession(user.id);
      expect(await getSessionUser(sid)).toEqual(user);
      const code = await createMobileAuthCode(user.id, sid);
      const consumed = await Promise.all([
        consumeMobileAuthCode(code),
        consumeMobileAuthCode(code),
      ]);
      expect(consumed.filter(Boolean)).toEqual([{ userId: user.id, sid }]);

      const fingerprint = 'ab'.repeat(20);
      await savePgpKey(user.id, fingerprint, {
        publicKey: 'public',
        privateKey: 'private',
        source: 'generated',
      });
      // Updating the public part must never lose the private key.
      expect(
        await savePgpKey(user.id, fingerprint, { publicKey: 'newer', verified: true }),
      ).toMatchObject({ publicKey: 'newer', privateKey: 'private', verified: true });
      expect(await listPgpKeys(user.id)).toHaveLength(1);
      expect(await deletePgpKey(user.id, fingerprint)).toBe(true);
      expect(await listPgpKeys(user.id)).toEqual([]);

      const contact = await createContact(user.id, {
        email,
        displayName: 'Example',
        favorite: false,
        notes: null,
        company: null,
        phone: null,
      });
      expect((await listContacts(user.id, 'AMP'))[0]?.favorite).toBe(false);
      expect((await updateContact(user.id, contact.id, { favorite: true }))?.favorite).toBe(true);

      const event = {
        icalUid: sub,
        recurrence: null,
        title: 'Initial',
        startsAt: '2030-06-01T11:01:00.123Z',
        endsAt: '2030-06-01T12:01:00.123Z',
        allDay: false,
        description: null,
        location: null,
        reminderMinutes: null,
      };
      const first = await upsertImportedEvent(user.id, event);
      expect(await upsertImportedEvent(user.id, { ...event, title: 'Updated' })).toMatchObject({
        id: first.id,
        startsAt: event.startsAt,
        title: 'Updated',
        allDay: false,
      });

      // Preferences: defaults, deep merge, persistence.
      expect((await getPrefs(user.id)).mailbox.pageSize).toBe(50);
      await updatePrefs(user.id, { mailbox: { pageSize: 100 } });
      await updatePrefs(user.id, { notifications: { newMail: { volume: 0.25 } } });
      const prefs = await getPrefs(user.id);
      expect(prefs.mailbox.pageSize).toBe(100);
      expect(prefs.notifications.newMail).toMatchObject({ volume: 0.25, enabled: true });

      // Sounds: binary round trip and ownership.
      const audio = Buffer.from([0x49, 0x44, 0x33, 0x00, 0xff, 0x10, 0x80]);
      const sound = await createSound(user.id, {
        name: 'Beep',
        mimeType: 'audio/mpeg',
        data: audio,
      });
      expect(sound).toMatchObject({ name: 'Beep', mimeType: 'audio/mpeg', size: audio.length });
      expect(await countSounds(user.id)).toBe(1);
      expect((await listSounds(user.id)).map((s) => s.id)).toEqual([sound.id]);
      expect((await getSoundData(user.id, sound.id))?.data.equals(audio)).toBe(true);
      expect(await getSoundData(randomUUID(), sound.id)).toBeNull();
      expect(await deleteSound(user.id, sound.id)).toBe(true);
      expect(await countSounds(user.id)).toBe(0);

      // Conversation indexes: round trip, replacement, encryption, ownership.
      const message = {
        uid: 7,
        id: '<a@b>',
        refs: ['<c@d>'],
        time: 1_700_000_000_000,
        from: { name: 'Zoë ✓', address: 'zoe@example.org' },
        subject: 'Grüße 👋',
        recipients: [email],
      };
      const index = { uidValidity: '12345678901', messages: [message] };
      expect(await loadThreadIndex(email, 'INBOX')).toBeNull();
      await saveThreadIndex(email, 'INBOX', { ...index, messages: [] });
      await saveThreadIndex(email, 'INBOX', index);
      await pruneThreadIndexes();
      expect(await loadThreadIndex(email.toUpperCase(), 'INBOX')).toEqual(index);
      expect(await loadThreadIndex(email, 'Sent')).toBeNull();
      expect(await loadThreadIndex('other-' + email, 'INBOX')).toBeNull();
      await pool.query('update users set email = $1 where id = $2', ['new-' + email, user.id]);
      expect(await loadThreadIndex('new-' + email, 'INBOX')).toBeNull();
      await pool.query('update users set email = $1 where id = $2', [email, user.id]);

      // Reminders: due window, snooze, re-arm on move, dismiss.
      const now = new Date();
      const startsAt = new Date(now.getTime() + 20 * 60_000);
      const meeting = await createEvent(user.id, {
        title: 'Reminder test',
        description: null,
        location: null,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(),
        allDay: false,
        recurrence: null,
        reminderMinutes: 15,
      });
      expect(meeting.reminderMinutes).toBe(15);
      const due = (within: number) =>
        listDueReminders(user.id, within * 60_000).then((list) => list.map((r) => r.eventId));
      expect(await due(1)).toEqual([]); // fires in ~5 minutes
      expect(await due(10)).toEqual([meeting.id]);
      const snoozeUntil = new Date(now.getTime() + 30 * 60_000).toISOString();
      expect(
        await setReminderState(user.id, meeting.id, { action: 'snooze', until: snoozeUntil }),
      ).toBe(true);
      expect(await due(10)).toEqual([]);
      expect((await listDueReminders(user.id, 40 * 60_000))[0]?.snoozedUntil).toBe(snoozeUntil);
      await updateEvent(user.id, meeting.id, {
        startsAt: new Date(startsAt.getTime() + 60_000).toISOString(),
        endsAt: new Date(startsAt.getTime() + 3_660_000).toISOString(),
      });
      expect(await due(10)).toEqual([meeting.id]); // moving it cleared the snooze
      await setReminderState(user.id, meeting.id, { action: 'dismiss' });
      expect(await due(60)).toEqual([]);
      expect(await setReminderState(randomUUID(), meeting.id, { action: 'dismiss' })).toBe(false);

      const series = await createEvent(user.id, {
        title: 'Daily',
        description: null,
        location: null,
        startsAt: startsAt.toISOString(),
        endsAt: new Date(startsAt.getTime() + 600_000).toISOString(),
        allDay: false,
        recurrence: 'daily',
        reminderMinutes: 5,
      });
      const occurrences = await pool.query<{ n: number | string }>(
        'select count(*) as n from calendar_events where series_id = $1 and reminder_minutes = 5',
        [series.seriesId],
      );
      expect(Number(occurrences.rows[0]?.n)).toBeGreaterThan(300);
    } finally {
      try {
        await pool.query('delete from users where oidc_sub=$1', [sub]);
      } finally {
        await closePool();
      }
    }
  },
);
