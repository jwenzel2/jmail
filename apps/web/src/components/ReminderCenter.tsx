import type { CalendarReminder, CalendarReminderAction } from '@jmail/shared';
import {
  ActionIcon,
  Button,
  Group,
  Menu,
  Paper,
  Portal,
  Stack,
  Text,
  ThemeIcon,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconBell, IconChevronDown, IconMapPin, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as calendarApi from '../api/calendar';
import { useDateFormat } from '../hooks/useDateFormat';
import { usePrefs } from '../hooks/usePrefs';
import { playSound } from '../utils/sounds';
import { applyToCache, relative, withTimes, type Timed } from '../utils/reminders';
import { isTabLeader } from '../utils/tabLeader';

/** How far ahead to fetch; exact timers are set for anything inside it. */
const LOOKAHEAD_SECONDS = 15 * 60;
const POLL_MS = 60_000;
const QUERY_KEY = ['calendarReminders'] as const;
const CHANNEL = 'jmail-reminders';

const SNOOZE_MINUTES = [5, 10, 15, 30, 60];

type ChannelMessage = { eventId: string; action: CalendarReminderAction };

function ReminderCard({
  reminder,
  now,
  onAction,
  onOpen,
}: {
  reminder: Timed;
  now: number;
  onAction: (action: CalendarReminderAction) => void;
  onOpen: () => void;
}) {
  const format = useDateFormat();
  const untilStart = Math.floor((reminder.start - now) / 60_000);
  const snooze = (minutes: number) =>
    onAction({ action: 'snooze', until: new Date(Date.now() + minutes * 60_000).toISOString() });

  return (
    <Paper
      withBorder
      shadow="md"
      p="sm"
      radius="md"
      w={340}
      maw="calc(100vw - 32px)"
      role="alertdialog"
      aria-label={`Reminder: ${reminder.title}`}
    >
      <Group align="flex-start" wrap="nowrap" gap="sm">
        <ThemeIcon variant="light" radius="xl" size="lg">
          <IconBell size={18} />
        </ThemeIcon>
        <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
          <Text
            fw={600}
            truncate
            style={{ cursor: 'pointer' }}
            onClick={onOpen}
            title="Open calendar"
          >
            {reminder.title}
          </Text>
          <Text size="sm">
            {relative(reminder.start, now, reminder.allDay)}
            {reminder.allDay ? '' : ` · ${format.time(new Date(reminder.start))}`}
          </Text>
          {reminder.location ? (
            <Group gap={4} wrap="nowrap">
              <IconMapPin size={13} />
              <Text size="xs" c="dimmed" truncate>
                {reminder.location}
              </Text>
            </Group>
          ) : null}
          <Group gap="xs" mt={6}>
            <Menu position="top-start" withArrow>
              <Menu.Target>
                <Button size="xs" variant="default" rightSection={<IconChevronDown size={14} />}>
                  Snooze
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                {SNOOZE_MINUTES.map((m) => (
                  <Menu.Item key={m} onClick={() => snooze(m)}>
                    {m < 60 ? `${m} minutes` : `${m / 60} hour`}
                  </Menu.Item>
                ))}
                {!reminder.allDay && untilStart >= 1 ? (
                  <Menu.Item
                    onClick={() =>
                      onAction({ action: 'snooze', until: new Date(reminder.start).toISOString() })
                    }
                  >
                    Until it starts
                  </Menu.Item>
                ) : null}
              </Menu.Dropdown>
            </Menu>
            <Button size="xs" onClick={() => onAction({ action: 'dismiss' })}>
              Dismiss
            </Button>
          </Group>
        </Stack>
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label="Dismiss reminder"
          onClick={() => onAction({ action: 'dismiss' })}
        >
          <IconX size={16} />
        </ActionIcon>
      </Group>
    </Paper>
  );
}

/**
 * Calendar reminder popups. Mounted once in the app layout: polls for
 * reminders due soon, sets an exact timer for the next one, and shows each
 * due reminder with Snooze / Dismiss until it is handled or the event ends.
 * State is saved server-side, and other open tabs are told over a
 * BroadcastChannel so the popup closes everywhere at once. One elected tab
 * plays the reminder sound and shows the desktop notification.
 */
export function ReminderCenter() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const prefs = usePrefs().notifications;
  const format = useDateFormat();
  const { data } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => calendarApi.getDueReminders(LOOKAHEAD_SECONDS),
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });

  const [now, setNow] = useState(() => Date.now());
  const reminders = useMemo(() => (data?.reminders ?? []).map(withTimes), [data]);
  const active = reminders
    .filter((r) => r.fireAt <= now && r.end > now)
    .sort((a, b) => a.start - b.start);

  // Wake exactly when the next reminder is due; otherwise tick every 30 s so
  // "starts in" text stays current and ended events drop off.
  useEffect(() => {
    const next = reminders
      .map((r) => r.fireAt)
      .filter((t) => t > now)
      .sort((a, b) => a - b)[0];
    const delay = Math.min(next !== undefined ? next - now : Infinity, 30_000);
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(250, delay));
    return () => window.clearTimeout(timer);
  }, [reminders, now]);

  // Sync dismiss/snooze across tabs.
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel(CHANNEL);
    bc.onmessage = (e: MessageEvent<ChannelMessage>) => {
      qc.setQueryData<{ reminders: CalendarReminder[] }>(QUERY_KEY, (list) =>
        applyToCache(list, e.data.eventId, e.data.action),
      );
      closeDesktop(e.data.eventId);
    };
    channel.current = bc;
    return () => {
      bc.close();
      channel.current = null;
    };
  }, [qc]);

  // Sound + desktop notification, once per reminder firing, in the leader tab.
  const announced = useRef(new Set<string>());
  const desktop = useRef(new Map<string, Notification>());
  const closeDesktop = (eventId: string) => {
    desktop.current.get(eventId)?.close();
    desktop.current.delete(eventId);
  };
  useEffect(() => {
    for (const r of active) {
      const key = `${r.eventId}:${r.fireAt}`;
      if (announced.current.has(key)) continue;
      announced.current.add(key);
      if (!isTabLeader()) continue;
      if (prefs.reminder.enabled) void playSound(prefs.reminder.soundId, prefs.reminder.volume);
      if (
        prefs.desktop &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        closeDesktop(r.eventId);
        const when = r.allDay ? 'All day' : format.time(new Date(r.start));
        const n = new Notification(r.title, {
          body: [relative(r.start, Date.now(), r.allDay), when, r.location]
            .filter(Boolean)
            .join(' · '),
          tag: `jmail-reminder-${r.eventId}`,
          requireInteraction: true,
        });
        n.onclick = () => {
          window.focus();
          n.close();
        };
        desktop.current.set(r.eventId, n);
      }
    }
  }, [active, prefs, format]);

  const act = useCallback(
    (eventId: string, action: CalendarReminderAction) => {
      const previous = qc.getQueryData<{ reminders: CalendarReminder[] }>(QUERY_KEY);
      qc.setQueryData(QUERY_KEY, applyToCache(previous, eventId, action));
      closeDesktop(eventId);
      channel.current?.postMessage({ eventId, action } satisfies ChannelMessage);
      calendarApi.setReminderState(eventId, action).catch(() => {
        qc.setQueryData(QUERY_KEY, previous);
        notifications.show({ color: 'red', message: 'Could not update the reminder.' });
      });
    },
    [qc],
  );

  if (active.length === 0) return null;

  return (
    <Portal>
      <Stack
        gap="sm"
        style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 300 }}
        aria-live="polite"
      >
        {active.length > 1 ? (
          <Group justify="flex-end">
            <Button
              size="compact-xs"
              variant="default"
              onClick={() => active.forEach((r) => act(r.eventId, { action: 'dismiss' }))}
            >
              Dismiss all ({active.length})
            </Button>
          </Group>
        ) : null}
        {active.slice(0, 4).map((r) => (
          <ReminderCard
            key={r.eventId}
            reminder={r}
            now={now}
            onAction={(action) => act(r.eventId, action)}
            onOpen={() => navigate('/calendar')}
          />
        ))}
        {active.length > 4 ? (
          <Text size="xs" c="dimmed" ta="right">
            +{active.length - 4} more
          </Text>
        ) : null}
      </Stack>
    </Portal>
  );
}
