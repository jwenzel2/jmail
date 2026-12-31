import { Badge, Group, Stack, Text } from '@mantine/core';
import { useDateFormat } from '../../hooks/useDateFormat';
import { formatFingerprint } from '../../pgp/keyring';
import type { KeyInfo } from '../../pgp/types';

export function KeyDetails({ info }: { info: KeyInfo }) {
  const formatDate = useDateFormat();
  const day = (date: Date) => formatDate.full(date.toISOString());
  return (
    <Stack gap={2} style={{ minWidth: 0 }}>
      <Group gap="xs">
        <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
          {info.userIds[0] ?? '(no name)'}
        </Text>
        {info.state !== 'ok' ? (
          <Badge color="red" size="sm" variant="light">
            {info.state}
          </Badge>
        ) : null}
        {!info.own && info.record.verified ? (
          <Badge color="green" size="sm" variant="light">
            verified
          </Badge>
        ) : null}
      </Group>
      {info.userIds.slice(1, 6).map((id) => (
        <Text key={id} size="xs" style={{ overflowWrap: 'anywhere' }}>
          {id}
        </Text>
      ))}
      <Text size="xs" ff="monospace" aria-label="Fingerprint">
        {formatFingerprint(info.fingerprint)}
      </Text>
      <Text size="xs" c="dimmed">
        {info.algorithm} · created {day(info.created)}
        {info.expires
          ? ` · ${info.state === 'expired' ? 'expired' : 'expires'} ${day(info.expires)}`
          : ''}
      </Text>
    </Stack>
  );
}
