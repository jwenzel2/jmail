import { Button, Group, Paper, Stack, Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import { useSaveKey } from '../../hooks/useKeyring';
import type { KeyInfo } from '../../pgp/types';
import { KeyDetails } from './KeyDetails';

function VerifyKey({ info, onDone }: { info: KeyInfo; onDone: () => void }) {
  const save = useSaveKey();
  const { verified } = info.record;
  return (
    <Stack>
      <Text size="sm">
        Ask the owner for their key&apos;s fingerprint in a way you trust, such as a phone call, and
        compare it with this one. Don&apos;t use an email for it.
      </Text>
      <Paper withBorder p="sm">
        <KeyDetails info={info} />
      </Paper>
      <Group justify="flex-end">
        <Button variant="default" onClick={onDone}>
          Cancel
        </Button>
        <Button
          color={verified ? 'red' : undefined}
          loading={save.isPending}
          onClick={() =>
            save.mutate(
              {
                fingerprint: info.fingerprint,
                publicKey: info.record.publicKey,
                verified: !verified,
              },
              { onSuccess: onDone },
            )
          }
        >
          {verified ? 'Mark as not verified' : 'It matches'}
        </Button>
      </Group>
    </Stack>
  );
}

export function openVerifyKey(info: KeyInfo): void {
  const id = modals.open({
    title: 'Verify this key',
    size: 'lg',
    zIndex: 400,
    children: <VerifyKey info={info} onDone={() => modals.close(id)} />,
  });
}
