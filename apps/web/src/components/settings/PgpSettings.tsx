import {
  DEFAULT_KEYSERVERS,
  MAX_KEYSERVERS,
  normalizeKeyserver,
  type UserPrefs,
  type UserPrefsPatch,
} from '@jmail/shared';
import {
  ActionIcon,
  Badge,
  Button,
  Card,
  Group,
  Loader,
  Menu,
  Paper,
  Radio,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  IconArrowUp,
  IconDotsVertical,
  IconPlus,
  IconSearch,
  IconTrash,
  IconUpload,
} from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { useDeleteKey, useKeyring, useSaveKey } from '../../hooks/useKeyring';
import { useSession } from '../../hooks/useSession';
import { primaryKey } from '../../pgp/keyring';
import { searchKeyservers } from '../../pgp/keyserver';
import { loadPgp } from '../../pgp/load';
import type { KeyInfo } from '../../pgp/types';
import { forget, useUnlockedKeys } from '../../pgp/unlocked';
import { downloadFile } from '../../utils/download';
import {
  backUpKey,
  openChangePassword,
  openGenerateKey,
  openImportKeys,
  openPublish,
} from '../pgp/keyDialogs';
import { KeyDetails } from '../pgp/KeyDetails';
import { openKeySearch } from '../pgp/KeySearch';
import { openVerifyKey } from '../pgp/VerifyKey';

type PgpPrefs = UserPrefs['pgp'];

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Card withBorder>
      <Stack>
        <div>
          <Title order={5}>{title}</Title>
          {description ? (
            <Text size="xs" c="dimmed">
              {description}
            </Text>
          ) : null}
        </div>
        {children}
      </Stack>
    </Card>
  );
}

/** Fetches newer versions of keys: renewals, new addresses and revocations. */
function useRefreshKeys(servers: string[]) {
  const save = useSaveKey();
  const [busy, setBusy] = useState(false);
  const refresh = async (keys: KeyInfo[]) => {
    setBusy(true);
    try {
      const pgp = await loadPgp();
      let updated = 0;
      let found = 0;
      for (const info of keys) {
        const answers = await searchKeyservers(servers, `0x${info.fingerprint}`);
        const matches = answers
          .flatMap((a) => a.keys)
          .filter((k) => k.fingerprint === info.fingerprint);
        if (!matches.length) continue;
        found += 1;
        let { publicKey } = info.record;
        for (const match of matches) {
          publicKey = await pgp.mergeKey(publicKey, match.record.publicKey);
        }
        if (publicKey === info.record.publicKey) continue;
        await save.mutateAsync({ fingerprint: info.fingerprint, publicKey });
        updated += 1;
      }
      notifications.show({
        message: found
          ? `Checked ${found} of ${keys.length} key${keys.length === 1 ? '' : 's'}; ${updated} updated.`
          : 'The keyservers have no newer version, or could not be reached.',
      });
    } catch {
      notifications.show({ color: 'red', message: 'The keys could not be updated.' });
    } finally {
      setBusy(false);
    }
  };
  return { busy, refresh };
}

function KeyRow({
  info,
  servers,
  email,
  primary,
  onMakePrimary,
  onRefresh,
}: {
  info: KeyInfo;
  servers: string[];
  email: string;
  primary: boolean;
  onMakePrimary: () => void;
  onRefresh: () => void;
}) {
  const remove = useDeleteKey();
  const unlocked = useUnlockedKeys().has(info.fingerprint);
  const shortId = info.fingerprint.slice(-16).toUpperCase();

  const confirmDelete = () =>
    modals.openConfirmModal({
      title: info.own ? 'Delete your private key?' : 'Delete this key?',
      children: info.own
        ? 'Messages encrypted to this key can never be read again, unless you have a backup of it.'
        : 'You can add it again later.',
      labels: { confirm: 'Delete', cancel: 'Cancel' },
      confirmProps: { color: 'red' },
      onConfirm: () => remove.mutate(info.fingerprint),
    });

  return (
    <Paper withBorder p="sm">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <KeyDetails info={info} />
          <Group gap="xs">
            {primary ? (
              <Badge size="sm" variant="light">
                in use
              </Badge>
            ) : null}
            {unlocked ? (
              <Badge
                size="sm"
                variant="light"
                color="orange"
                component="button"
                style={{ cursor: 'pointer' }}
                onClick={() => forget(info.fingerprint)}
              >
                unlocked · lock now
              </Badge>
            ) : null}
          </Group>
        </Stack>
        <Menu position="bottom-end" withArrow>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label={`Actions for ${info.userIds[0] ?? shortId}`}
            >
              <IconDotsVertical size={18} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            {info.own ? (
              <>
                {!primary && info.state === 'ok' ? (
                  <Menu.Item onClick={onMakePrimary}>Use this key</Menu.Item>
                ) : null}
                <Menu.Item onClick={() => openChangePassword(info)}>Change password</Menu.Item>
                <Menu.Item
                  onClick={() =>
                    backUpKey({
                      fingerprint: info.fingerprint,
                      privateKey: info.record.privateKey,
                    })
                  }
                >
                  Back up private key
                </Menu.Item>
                <Menu.Item
                  disabled={!servers.length}
                  onClick={() => openPublish(info, servers, email)}
                >
                  Publish to a keyserver
                </Menu.Item>
              </>
            ) : (
              <Menu.Item onClick={() => openVerifyKey(info)}>
                {info.record.verified ? 'Verification' : 'Verify'}
              </Menu.Item>
            )}
            <Menu.Item
              onClick={() => downloadFile(`public-key-0x${shortId}.asc`, info.record.publicKey)}
            >
              Download public key
            </Menu.Item>
            <Menu.Item disabled={!servers.length} onClick={onRefresh}>
              Check keyservers for updates
            </Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" onClick={confirmDelete}>
              Delete
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Group>
    </Paper>
  );
}

function Keyservers({
  servers,
  onChange,
}: {
  servers: PgpPrefs['keyservers'];
  onChange: (servers: PgpPrefs['keyservers']) => void;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const add = () => {
    const url = normalizeKeyserver(draft);
    if (!url) setError('Enter an address such as keys.example.org. Only https is supported.');
    else if (servers.some((s) => s.url === url)) setError('This server is already in the list.');
    else {
      onChange([...servers, { url, enabled: true }]);
      setDraft('');
    }
  };
  const missingDefaults = DEFAULT_KEYSERVERS.filter((d) => !servers.some((s) => s.url === d.url));

  return (
    <Section
      title="Keyservers"
      description="Searched for other people's keys, only when you ask. The servers see your IP address and what you search for."
    >
      <Stack gap="xs">
        {servers.length === 0 ? (
          <Text size="sm" c="dimmed">
            No keyservers. Keys can still be imported from files.
          </Text>
        ) : null}
        {servers.map((server, index) => (
          <Group key={server.url} justify="space-between" wrap="nowrap">
            <Switch
              label={server.url.replace('https://', '')}
              checked={server.enabled}
              onChange={(e) =>
                onChange(
                  servers.map((s) =>
                    s === server ? { ...s, enabled: e.currentTarget.checked } : s,
                  ),
                )
              }
            />
            <Group gap={4} wrap="nowrap">
              <Tooltip label="Move up">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  aria-label={`Move ${server.url} up`}
                  disabled={index === 0}
                  onClick={() => {
                    const next = [...servers];
                    next.splice(index, 1);
                    next.splice(index - 1, 0, server);
                    onChange(next);
                  }}
                >
                  <IconArrowUp size={16} />
                </ActionIcon>
              </Tooltip>
              <Tooltip label="Remove">
                <ActionIcon
                  variant="subtle"
                  color="red"
                  aria-label={`Remove ${server.url}`}
                  onClick={() => onChange(servers.filter((s) => s !== server))}
                >
                  <IconTrash size={16} />
                </ActionIcon>
              </Tooltip>
            </Group>
          </Group>
        ))}
      </Stack>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <Group align="flex-start">
          <TextInput
            style={{ flex: 1 }}
            aria-label="Keyserver address"
            placeholder="keys.example.org"
            value={draft}
            error={error}
            onChange={(e) => {
              setDraft(e.currentTarget.value);
              setError(null);
            }}
          />
          <Button
            type="submit"
            variant="default"
            disabled={!draft.trim() || servers.length >= MAX_KEYSERVERS}
          >
            Add
          </Button>
        </Group>
      </form>
      {missingDefaults.length ? (
        <Button
          variant="subtle"
          size="compact-xs"
          w="fit-content"
          onClick={() => onChange([...servers, ...missingDefaults].slice(0, MAX_KEYSERVERS))}
        >
          Add the standard servers back
        </Button>
      ) : null}
    </Section>
  );
}

export function PgpSettings({
  prefs,
  update,
}: {
  prefs: UserPrefs;
  update: (patch: UserPrefsPatch) => void;
}) {
  const p = prefs.pgp;
  const { user } = useSession();
  const email = user?.email ?? '';
  const keyring = useKeyring();
  const servers = p.keyservers.filter((s) => s.enabled).map((s) => s.url);
  const { busy, refresh } = useRefreshKeys(servers);

  if (keyring.isLoading) return <Loader />;
  if (!keyring.data) return <Text c="red">Your keys could not be loaded.</Text>;
  const own = keyring.data.filter((info) => info.own);
  const others = keyring.data.filter((info) => !info.own);
  const primary = primaryKey(keyring.data, p);

  const rows = (keys: KeyInfo[]) =>
    keys.map((info) => (
      <KeyRow
        key={info.fingerprint}
        info={info}
        servers={servers}
        email={email}
        primary={info === primary}
        onMakePrimary={() => update({ pgp: { primaryKey: info.fingerprint } })}
        onRefresh={() => void refresh([info])}
      />
    ));

  return (
    <Stack>
      <Section
        title="Your keys"
        description="Used to sign what you send and to read what others encrypt for you. Your private key is encrypted with its password in this browser before it is stored; the server never sees the password."
      >
        {own.length === 0 ? (
          <Text size="sm">You need a key of your own before you can sign or encrypt messages.</Text>
        ) : (
          rows(own)
        )}
        <Group>
          <Button
            variant={own.length ? 'default' : 'filled'}
            leftSection={<IconPlus size={16} />}
            onClick={() =>
              openGenerateKey(prefs.compose.displayName || user?.displayName || '', email)
            }
          >
            Create a key
          </Button>
          <Button variant="default" leftSection={<IconUpload size={16} />} onClick={openImportKeys}>
            Import a key
          </Button>
        </Group>
      </Section>

      <Section title="New messages">
        <Radio.Group
          label="For every new message"
          description={
            own.length
              ? 'You can change this for each message with the buttons next to Send.'
              : 'Create or import a key first.'
          }
          value={own.length ? p.defaultMode : 'none'}
          onChange={(v) => update({ pgp: { defaultMode: v as PgpPrefs['defaultMode'] } })}
        >
          <Stack gap="xs" mt="xs">
            <Radio value="none" label="Do nothing unless I ask" disabled={!own.length} />
            <Radio value="sign" label="Sign" disabled={!own.length} />
            <Radio
              value="encrypt"
              label="Encrypt"
              description="A message can only be sent encrypted if you have a key for every recipient."
              disabled={!own.length}
            />
            <Radio value="signEncrypt" label="Sign and encrypt" disabled={!own.length} />
          </Stack>
        </Radio.Group>
        <Select
          label="Remember my key password"
          description="Your key stays unlocked in this tab's memory for this long."
          w={260}
          allowDeselect={false}
          value={String(p.rememberMinutes)}
          onChange={(v) =>
            v && update({ pgp: { rememberMinutes: Number(v) as PgpPrefs['rememberMinutes'] } })
          }
          data={[
            { value: '0', label: 'Ask every time' },
            { value: '5', label: '5 minutes' },
            { value: '15', label: '15 minutes' },
            { value: '60', label: '1 hour' },
            { value: '-1', label: 'Until I close the page' },
          ]}
        />
      </Section>

      <Section
        title="Other people's keys"
        description="Needed to encrypt messages to them and to check their signatures."
      >
        {rows(others)}
        <Group>
          <Button
            variant="default"
            leftSection={<IconSearch size={16} />}
            onClick={() => openKeySearch()}
          >
            Find a key
          </Button>
          <Button variant="default" leftSection={<IconUpload size={16} />} onClick={openImportKeys}>
            Import a key
          </Button>
          {others.length ? (
            <Button
              variant="subtle"
              loading={busy}
              disabled={!servers.length}
              onClick={() => void refresh(others)}
            >
              Check all for updates
            </Button>
          ) : null}
        </Group>
      </Section>

      <Keyservers
        servers={p.keyservers}
        onChange={(keyservers) => update({ pgp: { keyservers } })}
      />
    </Stack>
  );
}
