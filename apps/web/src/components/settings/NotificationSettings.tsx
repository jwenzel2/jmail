import {
  BUILTIN_SOUNDS,
  MAX_SOUND_BYTES,
  MAX_SOUNDS_PER_USER,
  REMINDER_MINUTES_OPTIONS,
  type UserPrefs,
  type UserPrefsPatch,
} from '@jmail/shared';
import {
  ActionIcon,
  Alert,
  Button,
  Card,
  FileButton,
  Group,
  Select,
  Slider,
  Stack,
  Switch,
  Text,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconPlayerPlay, IconTrash, IconUpload } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError } from '../../api/client';
import * as soundsApi from '../../api/sounds';
import { formatBytes } from '../../utils/format';
import { reminderLabel } from '../../utils/reminders';
import { BUILTIN_SOUND_LABELS, forgetSound, playSound } from '../../utils/sounds';

type Notifs = UserPrefs['notifications'];
type SoundPref = Notifs['newMail'];

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function useSounds() {
  return useQuery({ queryKey: ['sounds'], queryFn: soundsApi.listSounds });
}

function SoundSetting({
  label,
  description,
  value,
  onChange,
  soundOptions,
}: {
  label: string;
  description: string;
  value: SoundPref;
  onChange: (patch: Partial<SoundPref>) => void;
  soundOptions: { group: string; items: { value: string; label: string }[] }[];
}) {
  // Volume is saved when the slider is released, not on every step.
  const [volume, setVolume] = useState(value.volume);
  return (
    <Stack gap="xs">
      <Switch
        label={label}
        description={description}
        checked={value.enabled}
        onChange={(e) => onChange({ enabled: e.currentTarget.checked })}
      />
      <Group gap="sm" align="end" wrap="wrap" pl={50}>
        <Select
          label="Sound"
          w={220}
          disabled={!value.enabled}
          allowDeselect={false}
          value={value.soundId}
          onChange={(soundId) => soundId && onChange({ soundId })}
          data={soundOptions}
        />
        <Stack gap={4} w={160}>
          <Text size="sm" fw={500}>
            Volume
          </Text>
          <Slider
            disabled={!value.enabled}
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={setVolume}
            onChangeEnd={(v) => onChange({ volume: v })}
            label={(v) => `${Math.round(v * 100)}%`}
          />
        </Stack>
        <Button
          variant="default"
          leftSection={<IconPlayerPlay size={14} />}
          disabled={!value.enabled}
          onClick={() => void playSound(value.soundId, volume)}
        >
          Preview
        </Button>
      </Group>
    </Stack>
  );
}

function UploadedSounds() {
  const qc = useQueryClient();
  const sounds = useSounds();
  const list = sounds.data?.sounds ?? [];

  const upload = useMutation({
    mutationFn: async (file: File) =>
      soundsApi.uploadSound(file.name.replace(/\.[^.]+$/, '') || 'Sound', await fileToBase64(file)),
    onSuccess: (sound) => {
      void qc.invalidateQueries({ queryKey: ['sounds'] });
      notifications.show({ color: 'green', message: `Added “${sound.name}”.` });
    },
    onError: (err) =>
      notifications.show({
        color: 'red',
        message: err instanceof ApiError ? err.message : 'Could not upload this sound.',
      }),
  });

  const remove = useMutation({
    mutationFn: soundsApi.deleteSound,
    onSuccess: (_res, id) => {
      forgetSound(id);
      void qc.invalidateQueries({ queryKey: ['sounds'] });
      // The server resets any setting that pointed at the deleted sound.
      void qc.invalidateQueries({ queryKey: ['prefs'] });
    },
    onError: () => notifications.show({ color: 'red', message: 'Could not delete the sound.' }),
  });

  const pick = (file: File | null) => {
    if (!file) return;
    if (file.size > MAX_SOUND_BYTES) {
      notifications.show({
        color: 'red',
        message: `“${file.name}” is ${formatBytes(file.size)}; sounds must be under ${formatBytes(MAX_SOUND_BYTES)}.`,
      });
      return;
    }
    upload.mutate(file);
  };

  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <div>
          <Text size="sm" fw={500}>
            Your sounds
          </Text>
          <Text size="xs" c="dimmed">
            MP3, OGG, WAV, WebM, M4A or FLAC, up to {formatBytes(MAX_SOUND_BYTES)}. Up to{' '}
            {MAX_SOUNDS_PER_USER} sounds.
          </Text>
        </div>
        <FileButton onChange={pick} accept="audio/*">
          {(props) => (
            <Button
              {...props}
              variant="default"
              leftSection={<IconUpload size={14} />}
              loading={upload.isPending}
              disabled={list.length >= MAX_SOUNDS_PER_USER}
            >
              Upload sound
            </Button>
          )}
        </FileButton>
      </Group>
      {list.length === 0 ? (
        <Text size="sm" c="dimmed">
          No uploaded sounds yet.
        </Text>
      ) : (
        list.map((sound) => (
          <Card key={sound.id} withBorder padding="xs">
            <Group justify="space-between" wrap="nowrap">
              <div style={{ minWidth: 0 }}>
                <Text size="sm" truncate>
                  {sound.name}
                </Text>
                <Text size="xs" c="dimmed">
                  {formatBytes(sound.size)}
                </Text>
              </div>
              <Group gap={4} wrap="nowrap">
                <Tooltip label="Preview">
                  <ActionIcon
                    variant="subtle"
                    aria-label={`Preview ${sound.name}`}
                    onClick={() => void playSound(sound.id, 0.7)}
                  >
                    <IconPlayerPlay size={16} />
                  </ActionIcon>
                </Tooltip>
                <Tooltip label="Delete">
                  <ActionIcon
                    variant="subtle"
                    color="red"
                    aria-label={`Delete ${sound.name}`}
                    loading={remove.isPending && remove.variables === sound.id}
                    onClick={() => remove.mutate(sound.id)}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Tooltip>
              </Group>
            </Group>
          </Card>
        ))
      )}
    </Stack>
  );
}

function permissionState(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

function DesktopNotifications({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const [permission, setPermission] = useState(permissionState);

  const toggle = async (checked: boolean) => {
    if (checked && permission === 'default') {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== 'granted') return;
    }
    onChange(checked);
  };

  return (
    <Stack gap="xs">
      <Switch
        label="Desktop notifications for calendar reminders"
        description="Also show reminders as system notifications, even when this tab is in the background."
        checked={enabled && permission === 'granted'}
        disabled={permission === 'unsupported' || permission === 'denied'}
        onChange={(e) => void toggle(e.currentTarget.checked)}
      />
      {permission === 'denied' ? (
        <Alert color="yellow" variant="light">
          Notifications are blocked for this site. Allow them in your browser&apos;s site settings
          to turn this on.
        </Alert>
      ) : permission === 'unsupported' ? (
        <Text size="xs" c="dimmed">
          This browser does not support desktop notifications.
        </Text>
      ) : null}
    </Stack>
  );
}

export function NotificationSettings({
  prefs,
  update,
}: {
  prefs: UserPrefs;
  update: (patch: UserPrefsPatch) => void;
}) {
  const n = prefs.notifications;
  const uploaded = useSounds().data?.sounds ?? [];
  const soundOptions = [
    {
      group: 'Built-in',
      items: BUILTIN_SOUNDS.map((name) => ({
        value: `builtin:${name}`,
        label: BUILTIN_SOUND_LABELS[name],
      })),
    },
    ...(uploaded.length
      ? [{ group: 'Uploaded', items: uploaded.map((s) => ({ value: s.id, label: s.name })) }]
      : []),
  ];

  return (
    <Stack>
      <Card withBorder>
        <Stack gap="md">
          <Text fw={600}>Sounds</Text>
          <SoundSetting
            label="Play a sound when new mail arrives"
            description="Plays in one jmail tab, on any page, while jmail is open."
            value={n.newMail}
            onChange={(patch) => update({ notifications: { newMail: patch } })}
            soundOptions={soundOptions}
          />
          <SoundSetting
            label="Play a sound for calendar reminders"
            description="Plays when a reminder pops up."
            value={n.reminder}
            onChange={(patch) => update({ notifications: { reminder: patch } })}
            soundOptions={soundOptions}
          />
          <UploadedSounds />
        </Stack>
      </Card>
      <Card withBorder>
        <Stack gap="md">
          <Text fw={600}>Calendar reminders</Text>
          <Select
            label="Default reminder for new events"
            w={260}
            allowDeselect={false}
            value={n.defaultReminderMinutes === null ? 'none' : String(n.defaultReminderMinutes)}
            onChange={(v) =>
              v &&
              update({
                notifications: { defaultReminderMinutes: v === 'none' ? null : Number(v) },
              })
            }
            data={[
              { value: 'none', label: 'No reminder' },
              ...REMINDER_MINUTES_OPTIONS.map((m) => ({
                value: String(m),
                label: reminderLabel(m),
              })),
            ]}
          />
          <DesktopNotifications
            enabled={n.desktop}
            onChange={(desktop) => update({ notifications: { desktop } })}
          />
        </Stack>
      </Card>
    </Stack>
  );
}
