import type { MessageDetail } from '@jmail/shared';
import { Alert, Button, Center, Group, Loader, Stack, Text } from '@mantine/core';
import {
  IconAlertTriangle,
  IconLock,
  IconLockOpen,
  IconShieldCheck,
  IconShieldQuestion,
  IconShieldX,
} from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useDateFormat } from '../../hooks/useDateFormat';
import { useKeyring } from '../../hooks/useKeyring';
import type { SignatureInfo } from '../../pgp/types';
import { openKeySearch } from './KeySearch';
import { openVerifyKey } from './VerifyKey';
import type { PgpMessageState } from './usePgpMessage';

function Line({
  color,
  icon,
  children,
  action,
}: {
  color: string;
  icon: ReactNode;
  children: ReactNode;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <Alert color={color} radius={0} py={6} icon={icon}>
      <Group justify="space-between" gap="xs">
        <Text size="sm">{children}</Text>
        {action ? (
          <Button size="compact-xs" variant="light" color={color} onClick={action.onClick}>
            {action.label}
          </Button>
        ) : null}
      </Group>
    </Alert>
  );
}

function SignatureLine({ signature, from }: { signature: SignatureInfo; from: string[] }) {
  const formatDate = useDateFormat();
  if (signature.status === 'none') return null;
  if (signature.status === 'invalid') {
    return (
      <Line color="red" icon={<IconShieldX size={18} />}>
        The signature is not valid. The message may have been changed. {signature.reason}
      </Line>
    );
  }
  if (signature.status === 'unknown') {
    return (
      <Line
        color="gray"
        icon={<IconShieldQuestion size={18} />}
        action={{ label: 'Find key', onClick: () => openKeySearch(signature.search) }}
      >
        Signed, but you don&apos;t have the key to check the signature.
      </Line>
    );
  }

  const { key, date } = signature;
  const signer = key.userIds[0] ?? 'an unnamed key';
  // The From line itself isn't signed: compare it with who signed.
  const matches = from.length === 1 && key.emails.includes(from[0]!.trim().toLowerCase());
  if (!matches) {
    return (
      <Line color="orange" icon={<IconAlertTriangle size={18} />}>
        Signed by {signer}, which is not the sender shown above.
      </Line>
    );
  }
  const when = date ? ` on ${formatDate.full(date.toISOString())}` : '';
  if (key.own || key.record.verified) {
    return (
      <Line color="green" icon={<IconShieldCheck size={18} />}>
        Signed by {signer}
        {when}.
      </Line>
    );
  }
  return (
    <Line
      color="blue"
      icon={<IconShieldCheck size={18} />}
      action={{ label: 'Verify key', onClick: () => openVerifyKey(key) }}
    >
      Valid signature by {signer}
      {when}. You haven&apos;t verified that this key is theirs.
    </Line>
  );
}

/** What is known about a message's encryption and signature, above its content. */
export function PgpBanner({ message, pgp }: { message: MessageDetail; pgp: PgpMessageState }) {
  const { opened, error, busy, kind } = pgp;
  if (!kind) return null;
  if (!opened && kind === 'signed') {
    return error ? (
      <Line color="yellow" icon={<IconAlertTriangle size={18} />}>
        This message is signed, but the signature could not be checked. {error}
      </Line>
    ) : null;
  }
  if (!opened) {
    if (!error) return null;
    return (
      <Line color="red" icon={<IconAlertTriangle size={18} />}>
        {error}
      </Line>
    );
  }
  return (
    <Stack gap={0}>
      {error && !busy ? (
        <Line color="yellow" icon={<IconAlertTriangle size={18} />}>
          {error}
        </Line>
      ) : null}
      {opened.encrypted ? (
        <Line color="green" icon={<IconLockOpen size={18} />}>
          This message was encrypted{opened.signature.status === 'none' ? ', but not signed' : ''}.
          Its subject was not.
        </Line>
      ) : null}
      <SignatureLine signature={opened.signature} from={message.from.map((a) => a.address)} />
    </Stack>
  );
}

/** In place of the content of a message that hasn't been decrypted. */
export function EncryptedPlaceholder({ pgp }: { pgp: PgpMessageState }) {
  const keyring = useKeyring();
  const hasKey = keyring.data?.some((info) => info.own) ?? false;
  return (
    <Center p="xl">
      <Stack align="center" gap="sm">
        <IconLock size={32} />
        <Text>This message is encrypted.</Text>
        {pgp.busy || keyring.isLoading ? (
          <Loader size="sm" />
        ) : keyring.isError ? (
          <Text size="sm" c="dimmed">
            Your keys could not be loaded.
          </Text>
        ) : hasKey ? (
          <Button onClick={pgp.decrypt}>Decrypt</Button>
        ) : (
          <Text size="sm" c="dimmed" ta="center">
            To read it, import the key it was encrypted to in Settings → Encryption.
          </Text>
        )}
      </Stack>
    </Center>
  );
}
