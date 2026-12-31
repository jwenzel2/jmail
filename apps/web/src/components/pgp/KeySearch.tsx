import { Alert, Button, Group, Loader, Paper, Stack, Text, TextInput } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { useCallback, useEffect, useState } from 'react';
import { useKeyring, useSaveKey } from '../../hooks/useKeyring';
import { usePrefs } from '../../hooks/usePrefs';
import { searchKeyservers, type ServerAnswer } from '../../pgp/keyserver';
import type { KeyInfo } from '../../pgp/types';
import { KeyDetails } from './KeyDetails';

/** Finds keys on the user's keyservers and adds the chosen ones to the keyring. */
export function KeySearch({ initial = '' }: { initial?: string }) {
  const servers = usePrefs().pgp.keyservers;
  const enabled = servers.filter((s) => s.enabled).map((s) => s.url);
  const enabledKey = enabled.join('\n');
  const keyring = useKeyring().data ?? [];
  const save = useSaveKey();
  const [query, setQuery] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<ServerAnswer[] | null>(null);

  const search = useCallback(
    async (text: string) => {
      const term = text.trim().replace(/^(?:0x)?([0-9a-f\s]{16,})$/i, (_, id: string) => {
        return `0x${id.replace(/\s+/g, '')}`;
      });
      if (!term) return;
      setBusy(true);
      setAnswers(await searchKeyservers(enabledKey ? enabledKey.split('\n') : [], term));
      setBusy(false);
    },
    [enabledKey],
  );
  useEffect(() => {
    if (initial) void search(initial);
  }, [initial, search]);

  // The same key is often on several servers.
  const found = new Map<string, { info: KeyInfo; servers: string[] }>();
  for (const { server, keys } of answers ?? []) {
    const host = new URL(server).host;
    for (const info of keys) {
      const entry = found.get(info.fingerprint);
      if (entry) entry.servers.push(host);
      else found.set(info.fingerprint, { info, servers: [host] });
    }
  }

  const add = (info: KeyInfo) =>
    save.mutate(
      {
        fingerprint: info.fingerprint,
        publicKey: info.record.publicKey,
        source: info.record.source,
      },
      {
        onError: () => notifications.show({ color: 'red', message: 'The key could not be saved.' }),
      },
    );

  if (!enabled.length) {
    return (
      <Text size="sm" c="dimmed">
        No keyservers are turned on. Add one in Settings → Encryption.
      </Text>
    );
  }

  return (
    <Stack>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void search(query);
        }}
      >
        <Group align="flex-end" wrap="nowrap">
          <TextInput
            style={{ flex: 1 }}
            label="Email address or key ID"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
          <Button type="submit" loading={busy} disabled={!query.trim()}>
            Search
          </Button>
        </Group>
      </form>
      {busy ? <Loader size="sm" /> : null}
      {answers && !busy ? (
        <>
          {found.size === 0 ? <Text size="sm">No matching keys were found.</Text> : null}
          {found.size > 0 ? (
            <Alert color="blue" p="xs">
              Many keyservers let anyone upload a key under any name. Compare the fingerprint with
              its owner, by phone or in person, before relying on it.
            </Alert>
          ) : null}
          {[...found.values()].map(({ info, servers: from }) => {
            const have = keyring.some((k) => k.fingerprint === info.fingerprint);
            return (
              <Paper key={info.fingerprint} withBorder p="sm">
                <Group justify="space-between" wrap="nowrap" align="flex-start">
                  <Stack gap={2} style={{ minWidth: 0 }}>
                    <KeyDetails info={info} />
                    <Text size="xs" c="dimmed">
                      From {from.join(', ')}
                    </Text>
                  </Stack>
                  <Button
                    size="xs"
                    style={{ flex: 'none' }}
                    disabled={have || info.state === 'invalid'}
                    loading={save.isPending}
                    onClick={() => add(info)}
                  >
                    {have ? 'Added' : 'Add key'}
                  </Button>
                </Group>
              </Paper>
            );
          })}
          {answers
            .filter((a) => a.error)
            .map((a) => (
              <Text key={a.server} size="xs" c="dimmed">
                {new URL(a.server).host} {a.error}.
              </Text>
            ))}
        </>
      ) : null}
    </Stack>
  );
}

export function openKeySearch(search = ''): void {
  modals.open({
    title: 'Find a key',
    size: 'lg',
    zIndex: 400,
    children: <KeySearch initial={search} />,
  });
}
