import { userAliasInputSchema, type Alias, type UserAliasList } from '@jmail/shared';
import {
  ActionIcon,
  Button,
  Card,
  Group,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from '@mantine/core';
import { IconTrash } from '@tabler/icons-react';
import { useState, type FormEvent } from 'react';
import { useCreateMyAlias, useDeleteMyAlias, useSetMyAliasEnabled } from '../../hooks/useAliases';
import { DeleteAliasModal } from '../DeleteAliasModal';

export function AliasSettings({ data }: { data: UserAliasList }) {
  const [name, setName] = useState('');
  const [domain, setDomain] = useState(data.domains[0] ?? '');
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Alias | null>(null);
  const create = useCreateMyAlias();
  const toggle = useSetMyAliasEnabled();
  const remove = useDeleteMyAlias();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const input = userAliasInputSchema.safeParse({ source: `${name.trim()}@${domain}` });
    if (!input.success) {
      setError(input.error.issues[0]?.message ?? 'Enter a valid address');
      return;
    }
    create.mutate(input.data.source, { onSuccess: () => setName('') });
  };

  return (
    <Card withBorder>
      <Stack gap="md">
        <div>
          <Text fw={600}>Aliases</Text>
          <Text size="sm" c="dimmed">
            Extra addresses that deliver to your mailbox. Changes apply to new mail right away.
          </Text>
        </div>
        <form onSubmit={submit}>
          <Group align="flex-start" gap="xs">
            <TextInput
              aria-label="New alias"
              placeholder="new-alias"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              flex="1 1 160px"
              value={name}
              error={error}
              onChange={(e) => {
                setName(e.currentTarget.value);
                setError(null);
              }}
            />
            <Select
              aria-label="Domain"
              flex="1 1 160px"
              allowDeselect={false}
              value={domain}
              onChange={(v) => v && setDomain(v)}
              data={data.domains.map((d) => ({ value: d, label: `@${d}` }))}
            />
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>
              Add
            </Button>
          </Group>
        </form>
        {data.aliases.length === 0 ? (
          <Text size="sm" c="dimmed">
            You have no aliases yet.
          </Text>
        ) : (
          data.aliases.map((alias) => (
            <Group key={alias.id} justify="space-between" wrap="nowrap">
              <Text
                size="sm"
                c={alias.enabled ? undefined : 'dimmed'}
                style={{ overflowWrap: 'anywhere' }}
              >
                {alias.source}
              </Text>
              <Group gap="sm" wrap="nowrap">
                <Switch
                  aria-label={`Deliver mail for ${alias.source}`}
                  checked={alias.enabled}
                  disabled={toggle.isPending}
                  onChange={(e) =>
                    toggle.mutate({ id: alias.id, enabled: e.currentTarget.checked })
                  }
                />
                <ActionIcon
                  variant="subtle"
                  color="red"
                  aria-label={`Delete ${alias.source}`}
                  onClick={() => setDeleting(alias)}
                >
                  <IconTrash size={16} />
                </ActionIcon>
              </Group>
            </Group>
          ))
        )}
      </Stack>
      <DeleteAliasModal
        alias={deleting}
        pending={remove.isPending}
        onClose={() => setDeleting(null)}
        onConfirm={(alias) => remove.mutate(alias.id, { onSettled: () => setDeleting(null) })}
      />
    </Card>
  );
}
