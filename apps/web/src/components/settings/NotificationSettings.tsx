import type { UserPrefs, UserPrefsPatch } from '@jmail/shared';
import { Text } from '@mantine/core';

export function NotificationSettings(_props: {
  prefs: UserPrefs;
  update: (patch: UserPrefsPatch) => void;
}) {
  return <Text c="dimmed">Notification settings are coming soon.</Text>;
}
