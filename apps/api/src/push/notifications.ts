import { deleteDeviceByToken, listEnabledDevicesForUser } from '../repositories/mobileDevices.js';
import { isPushConfigured, sendDataMessage } from './fcm.js';

export interface NewMailPush {
  sender?: string;
  subject?: string;
  preview?: string;
  messageId?: string;
  /** Folder and UID let the app open the message when the notification is tapped. */
  folder?: string;
  uid?: number;
}

/**
 * Sends a data push to every notification-enabled device of a user.
 * Best-effort: failures are swallowed, and tokens FCM reports as unregistered
 * are pruned from the database. A no-op when push is not configured.
 */
async function pushToUser(userId: string, data: Record<string, string>): Promise<void> {
  if (!isPushConfigured()) return;

  const devices = await listEnabledDevicesForUser(userId);
  if (devices.length === 0) return;

  await Promise.all(
    devices.map(async (device) => {
      const result = await sendDataMessage(device.fcmToken, data).catch(() => ({
        ok: false,
        unregistered: false,
      }));
      if (result.unregistered) {
        await deleteDeviceByToken(device.fcmToken).catch(() => undefined);
      }
    }),
  );
}

/** Sends a new-mail push (`type: mail`) to every notification-enabled device of a user. */
export async function notifyNewMail(userId: string, payload: NewMailPush): Promise<void> {
  const data: Record<string, string> = { type: 'mail' };
  if (payload.sender) data.sender = payload.sender;
  if (payload.subject) data.subject = payload.subject;
  if (payload.preview) data.preview = payload.preview;
  if (payload.messageId) data.messageId = payload.messageId;
  if (payload.folder) data.folder = payload.folder;
  if (payload.uid !== undefined) data.uid = String(payload.uid);
  await pushToUser(userId, data);
}

const CALENDAR_DEBOUNCE_MS = 2_000;
const calendarTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Tells the user's devices their calendar changed (`type: calendar`) so they
 * re-sync and reschedule reminders. Debounced per user, so a burst of changes
 * (an import, a repeating series) sends one push.
 */
export function notifyCalendarChanged(userId: string): void {
  if (!isPushConfigured()) return;
  const existing = calendarTimers.get(userId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    calendarTimers.delete(userId);
    void pushToUser(userId, { type: 'calendar' }).catch(() => undefined);
  }, CALENDAR_DEBOUNCE_MS);
  timer.unref?.();
  calendarTimers.set(userId, timer);
}
