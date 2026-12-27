import type { Alias } from '@jmail/shared';
import { Button, Group, Modal, Stack, Text } from '@mantine/core';

/** Asks before deleting an alias; open while `alias` is set. */
export function DeleteAliasModal({
  alias,
  pending,
  onClose,
  onConfirm,
}: {
  alias: Alias | null;
  pending: boolean;
  onClose: () => void;
  onConfirm: (alias: Alias) => void;
}) {
  return (
    <Modal opened={alias !== null} onClose={onClose} title="Delete alias?">
      {alias ? (
        <Stack>
          <Text size="sm">
            Mail to <b>{alias.source}</b> will no longer be delivered to <b>{alias.destination}</b>.
            To stop it temporarily, turn the alias off instead.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button color="red" loading={pending} onClick={() => onConfirm(alias)}>
              Delete
            </Button>
          </Group>
        </Stack>
      ) : null}
    </Modal>
  );
}
