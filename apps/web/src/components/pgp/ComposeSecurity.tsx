import { ActionIcon, Alert, Button, Group, Text, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconLock, IconLockOpen, IconWritingSign } from '@tabler/icons-react';
import type { Security } from '../../pgp/types';
import { openKeySearch } from './KeySearch';

/** Sign and encrypt switches for one message. */
export function SecurityToggles({
  security,
  available,
  onChange,
}: {
  security: Security;
  /** The user has a key of their own. */
  available: boolean;
  onChange: (security: Security) => void;
}) {
  const toggle = (patch: Partial<Security>) => {
    if (!available && !security.sign && !security.encrypt) {
      notifications.show({
        message: 'Create or import a key in Settings → Encryption first.',
      });
      return;
    }
    onChange({ ...security, ...patch });
  };
  return (
    <>
      <Tooltip label={security.encrypt ? 'Encrypted. Click to turn off.' : 'Encrypt'}>
        <ActionIcon
          size="lg"
          variant={security.encrypt ? 'light' : 'subtle'}
          color={security.encrypt ? 'green' : 'gray'}
          aria-label="Encrypt"
          aria-pressed={security.encrypt}
          onClick={() => toggle({ encrypt: !security.encrypt })}
        >
          {security.encrypt ? <IconLock size={18} /> : <IconLockOpen size={18} />}
        </ActionIcon>
      </Tooltip>
      <Tooltip label={security.sign ? 'Signed. Click to turn off.' : 'Sign'}>
        <ActionIcon
          size="lg"
          variant={security.sign ? 'light' : 'subtle'}
          color={security.sign ? 'green' : 'gray'}
          aria-label="Sign"
          aria-pressed={security.sign}
          onClick={() => toggle({ sign: !security.sign })}
        >
          <IconWritingSign size={18} />
        </ActionIcon>
      </Tooltip>
    </>
  );
}

/** Recipients without a key, or a note on what encryption leaves readable. */
export function EncryptionNotice({
  missing,
  onTurnOff,
}: {
  missing: string[];
  onTurnOff: () => void;
}) {
  if (!missing.length) {
    return (
      <Text size="xs" c="dimmed" px="sm" pt={4}>
        The message and attachments will be encrypted. The subject and the recipients will not.
      </Text>
    );
  }
  return (
    <Alert color="yellow" radius={0} py={6}>
      <Group justify="space-between" gap="xs">
        <Text size="sm">You have no usable key for {missing.join(', ')}.</Text>
        <Group gap="xs">
          <Button
            size="compact-xs"
            variant="light"
            color="yellow"
            onClick={() => openKeySearch(missing[0])}
          >
            Find key
          </Button>
          <Button size="compact-xs" variant="subtle" color="gray" onClick={onTurnOff}>
            Don&apos;t encrypt
          </Button>
        </Group>
      </Group>
    </Alert>
  );
}
