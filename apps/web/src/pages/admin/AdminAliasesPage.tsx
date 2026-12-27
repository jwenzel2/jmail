import { adminAliasInputSchema, type Alias } from '@jmail/shared';
import {
  ActionIcon,
  Alert,
  Button,
  Container,
  Group,
  Loader,
  Modal,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconPencil, IconPlus, IconSearch, IconTrash } from '@tabler/icons-react';
import { useState, type FormEvent } from 'react';
import { DeleteAliasModal } from '../../components/DeleteAliasModal';
import {
  useAllAliases,
  useCreateAlias,
  useDeleteAlias,
  useUpdateAlias,
} from '../../hooks/useAliases';

/** Add form, or edit form when given an alias. */
function AliasForm({ alias, onDone }: { alias: Alias | null; onDone: () => void }) {
  const [source, setSource] = useState(alias?.source ?? '');
  const [destination, setDestination] = useState(alias?.destination ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useCreateAlias();
  const update = useUpdateAlias();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const input = adminAliasInputSchema.safeParse({
      source,
      destination,
      enabled: alias?.enabled ?? true,
    });
    if (!input.success) {
      setErrors(Object.fromEntries(input.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    if (alias) {
      const patch = { source: input.data.source, destination: input.data.destination };
      update.mutate({ id: alias.id, patch }, { onSuccess: onDone });
    } else {
      create.mutate(input.data, { onSuccess: onDone });
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <Stack>
        <TextInput
          label="Alias address"
          description="Use @example.com to catch all other mail for a domain."
          placeholder="sales@example.com"
          data-autofocus
          value={source}
          error={errors.source}
          onChange={(e) => setSource(e.currentTarget.value)}
        />
        <TextInput
          label="Deliver to"
          description="For several recipients, add one alias for each."
          placeholder="alice@example.com"
          value={destination}
          error={errors.destination}
          onChange={(e) => setDestination(e.currentTarget.value)}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending || update.isPending}>
            {alias ? 'Save' : 'Add alias'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export function AdminAliasesPage() {
  const { data, isLoading, error } = useAllAliases();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Alias | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Alias | null>(null);
  const update = useUpdateAlias();
  const remove = useDeleteAlias();

  const needle = search.trim().toLowerCase();
  const rows = (data?.aliases ?? []).filter((a) =>
    `${a.source} ${a.destination}`.toLowerCase().includes(needle),
  );

  let content;
  if (isLoading) {
    content = <Loader />;
  } else if (!data) {
    content = <Alert color="red">{error?.message ?? 'Failed to load aliases.'}</Alert>;
  } else if (!data.available) {
    content = (
      <Alert color="yellow" title="Alias database not configured">
        Set ALIASES_DATABASE_URL and ALIAS_DOMAINS on the API server to manage aliases here.
      </Alert>
    );
  } else {
    content = (
      <>
        <Group justify="space-between">
          <TextInput
            aria-label="Search aliases"
            placeholder="Search by address"
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
          />
          <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>
            Add alias
          </Button>
        </Group>
        <Table.ScrollContainer minWidth={560}>
          <Table striped highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Alias</Table.Th>
                <Table.Th>Delivers to</Table.Th>
                <Table.Th w={80}>Enabled</Table.Th>
                <Table.Th w={90} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((alias) => (
                <Table.Tr key={alias.id} c={alias.enabled ? undefined : 'dimmed'}>
                  <Table.Td>{alias.source}</Table.Td>
                  <Table.Td>{alias.destination}</Table.Td>
                  <Table.Td>
                    <Switch
                      aria-label={`Enable ${alias.source} to ${alias.destination}`}
                      checked={alias.enabled}
                      disabled={update.isPending}
                      onChange={(e) =>
                        update.mutate({
                          id: alias.id,
                          patch: { enabled: e.currentTarget.checked },
                        })
                      }
                    />
                  </Table.Td>
                  <Table.Td>
                    <Group gap={4} wrap="nowrap" justify="flex-end">
                      <ActionIcon
                        variant="subtle"
                        aria-label={`Edit ${alias.source}`}
                        onClick={() => setEditing(alias)}
                      >
                        <IconPencil size={16} />
                      </ActionIcon>
                      <ActionIcon
                        variant="subtle"
                        color="red"
                        aria-label={`Delete ${alias.source}`}
                        onClick={() => setDeleting(alias)}
                      >
                        <IconTrash size={16} />
                      </ActionIcon>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
              {rows.length === 0 ? (
                <Table.Tr>
                  <Table.Td colSpan={4}>
                    <Text c="dimmed" ta="center" size="sm">
                      {needle ? 'No aliases match your search' : 'No aliases yet'}
                    </Text>
                  </Table.Td>
                </Table.Tr>
              ) : null}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      </>
    );
  }

  return (
    <Container py="lg" size="lg">
      <Stack>
        <Title order={3}>Aliases</Title>
        {content}
      </Stack>
      <Modal
        opened={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Add alias' : 'Edit alias'}
      >
        {editing ? (
          <AliasForm alias={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
        ) : null}
      </Modal>
      <DeleteAliasModal
        alias={deleting}
        pending={remove.isPending}
        onClose={() => setDeleting(null)}
        onConfirm={(alias) => remove.mutate(alias.id, { onSettled: () => setDeleting(null) })}
      />
    </Container>
  );
}
