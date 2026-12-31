import {
  Alert,
  Button,
  Checkbox,
  FileButton,
  Group,
  PasswordInput,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { useState, type ReactNode } from 'react';
import { useKeyring, useSaveKey } from '../../hooks/useKeyring';
import type { ImportedKey, NewKey } from '../../pgp/core';
import { loadPgp } from '../../pgp/load';
import { publishKey } from '../../pgp/keyserver';
import type { KeyInfo } from '../../pgp/types';
import { forget } from '../../pgp/unlocked';
import { downloadFile } from '../../utils/download';

const MIN_PASSWORD_LENGTH = 10;

function open(title: string, body: (close: () => void) => ReactNode): void {
  const id = modals.open({
    title,
    size: 'lg',
    zIndex: 400,
    // A slip of the mouse shouldn't throw away a half-filled form.
    closeOnClickOutside: false,
    children: body(() => modals.close(id)),
  });
}

/** A new password, typed twice. Reports null until it is acceptable. */
function NewPassword({ onChange }: { onChange: (password: string | null) => void }) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const change = (a: string, b: string) => {
    setFirst(a);
    setSecond(b);
    onChange(a.length >= MIN_PASSWORD_LENGTH && a === b ? a : null);
  };
  return (
    <>
      <PasswordInput
        label="Key password"
        description={`At least ${MIN_PASSWORD_LENGTH} characters; several random words work well.`}
        autoComplete="new-password"
        value={first}
        error={first && first.length < MIN_PASSWORD_LENGTH ? 'Too short' : null}
        onChange={(e) => change(e.currentTarget.value, second)}
      />
      <PasswordInput
        label="Repeat the password"
        autoComplete="new-password"
        value={second}
        error={second && second !== first ? 'The passwords differ' : null}
        onChange={(e) => change(first, e.currentTarget.value)}
      />
    </>
  );
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function backUpKey(info: { fingerprint: string; privateKey: string | null }): void {
  if (!info.privateKey) return;
  downloadFile(`private-key-0x${info.fingerprint.slice(-16).toUpperCase()}.asc`, info.privateKey);
}

function GenerateKey({
  name: initialName,
  email,
  close,
}: {
  name: string;
  email: string;
  close: () => void;
}) {
  const save = useSaveKey();
  const [name, setName] = useState(initialName);
  const [years, setYears] = useState('2');
  const [password, setPassword] = useState<string | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<NewKey | null>(null);

  if (created) {
    return (
      <Stack>
        <Alert color="green">Your key is ready to use.</Alert>
        <Text size="sm">
          Keep both files somewhere safe, away from this computer. The backup restores your key; it
          still needs your password. The revocation certificate lets you tell others to stop using
          the key if you lose it or forget the password.
        </Text>
        <Group>
          <Button
            onClick={() =>
              backUpKey({ fingerprint: created.fingerprint, privateKey: created.privateKey })
            }
          >
            Download backup
          </Button>
          <Button
            variant="default"
            onClick={() =>
              downloadFile(
                `revocation-0x${created.fingerprint.slice(-16).toUpperCase()}.asc`,
                created.revocationCertificate,
              )
            }
          >
            Download revocation certificate
          </Button>
        </Group>
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            Done
          </Button>
        </Group>
      </Stack>
    );
  }

  const create = async () => {
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      const key = await (
        await loadPgp()
      ).generateKey({
        name: name.trim(),
        email,
        passphrase: password,
        expiresInYears: Number(years),
      });
      await save.mutateAsync({
        fingerprint: key.fingerprint,
        publicKey: key.publicKey,
        privateKey: key.privateKey,
        verified: true,
        source: 'generated',
      });
      setCreated(key);
    } catch (err) {
      setError(`The key could not be created. ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <Stack>
        <TextInput
          label="Name"
          description="Part of the key, so everyone who has it can see it."
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
        <TextInput label="Email address" value={email} disabled />
        <Select
          label="Expires after"
          allowDeselect={false}
          value={years}
          onChange={(v) => v && setYears(v)}
          comboboxProps={{ zIndex: 500 }}
          data={[
            { value: '1', label: '1 year' },
            { value: '2', label: '2 years' },
            { value: '5', label: '5 years' },
            { value: '0', label: 'Never' },
          ]}
        />
        <NewPassword onChange={setPassword} />
        <Checkbox
          label="I understand that nobody can reset this password. Without it, my encrypted messages can't be read."
          checked={understood}
          onChange={(e) => setUnderstood(e.currentTarget.checked)}
        />
        {error ? <Alert color="red">{error}</Alert> : null}
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={!password || !understood}>
            Create key
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export const openGenerateKey = (name: string, email: string) =>
  open('Create a key', (close) => <GenerateKey name={name} email={email} close={close} />);

function ImportKeys({ close }: { close: () => void }) {
  const save = useSaveKey();
  const keyring = useKeyring().data ?? [];
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Private keys without a password, which must get one before they are stored. */
  const [unprotected, setUnprotected] = useState<ImportedKey[]>([]);
  const [password, setPassword] = useState<string | null>(null);

  const store = async (keys: ImportedKey[], newPassword: string | null) => {
    const pgp = await loadPgp();
    for (const key of keys) {
      const have = keyring.find((k) => k.fingerprint === key.fingerprint);
      let privateKey: string | undefined;
      if (key.privateKey) {
        if (key.locked) privateKey = key.privateKey.armor();
        else if (newPassword) privateKey = await pgp.lockKey(key.privateKey, newPassword);
        else throw new Error('A private key needs a password.');
      }
      await save.mutateAsync({
        fingerprint: key.fingerprint,
        publicKey: have ? await pgp.mergeKey(have.record.publicKey, key.publicKey) : key.publicKey,
        privateKey,
        ...(key.privateKey ? { verified: true } : {}),
        ...(have ? {} : { source: 'import' }),
      });
    }
    notifications.show({
      color: 'green',
      message: `Imported ${keys.length} key${keys.length === 1 ? '' : 's'}.`,
    });
    close();
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(`The key could not be imported. ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const read = (data: Uint8Array) =>
    run(async () => {
      const keys = await (await loadPgp()).readKeys(data);
      if (!keys.length) throw new Error('No key was found.');
      if (keys.some((k) => k.privateKey && !k.locked)) setUnprotected(keys);
      else await store(keys, null);
    });

  if (unprotected.length) {
    return (
      <Stack>
        <Text size="sm">
          This private key has no password. Choose one; the key is encrypted with it before it is
          saved.
        </Text>
        <NewPassword onChange={setPassword} />
        {error ? <Alert color="red">{error}</Alert> : null}
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={!password}
            onClick={() => void run(() => store(unprotected, password))}
          >
            Import
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <Stack>
      <Textarea
        label="Key"
        description="Someone's public key, or your own private key from another program. Your private key stays protected by its password."
        placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----"
        minRows={6}
        maxRows={12}
        autosize
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
      />
      {error ? <Alert color="red">{error}</Alert> : null}
      <Group justify="space-between">
        <FileButton
          onChange={(file) =>
            file && void file.arrayBuffer().then((data) => read(new Uint8Array(data)))
          }
        >
          {(props) => (
            <Button variant="default" {...props}>
              Choose a file
            </Button>
          )}
        </FileButton>
        <Group>
          <Button variant="default" onClick={close}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={!text.trim()}
            onClick={() => void read(new TextEncoder().encode(text))}
          >
            Import
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}

export const openImportKeys = () => open('Import a key', (close) => <ImportKeys close={close} />);

function ChangePassword({ info, close }: { info: KeyInfo; close: () => void }) {
  const save = useSaveKey();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const change = async () => {
    if (!password) return;
    setBusy(true);
    setError(null);
    try {
      const pgp = await loadPgp();
      const key = await pgp.unlockKey(info.record.privateKey ?? '', current);
      if (!key) {
        setError('The current password is wrong.');
        return;
      }
      await save.mutateAsync({
        fingerprint: info.fingerprint,
        publicKey: info.record.publicKey,
        privateKey: await pgp.lockKey(key, password),
      });
      forget(info.fingerprint);
      notifications.show({
        color: 'green',
        message: 'Password changed. Earlier backups still open with the old one.',
      });
      close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void change();
      }}
    >
      <Stack>
        <PasswordInput
          label="Current password"
          autoComplete="off"
          value={current}
          onChange={(e) => setCurrent(e.currentTarget.value)}
        />
        <NewPassword onChange={setPassword} />
        {error ? <Alert color="red">{error}</Alert> : null}
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={!current || !password}>
            Change password
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

export const openChangePassword = (info: KeyInfo) =>
  open('Change key password', (close) => <ChangePassword info={info} close={close} />);

function Publish({
  info,
  servers,
  email,
  close,
}: {
  info: KeyInfo;
  servers: string[];
  email: string;
  close: () => void;
}) {
  const [server, setServer] = useState(servers[0] ?? null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const publish = async () => {
    if (!server) return;
    setBusy(true);
    try {
      setResult({ ok: true, text: await publishKey(server, info.record.publicKey, email) });
    } catch (err) {
      setResult({ ok: false, text: `The key may not have been uploaded. ${errorText(err)}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack>
      <Text size="sm">
        Others can then find your public key by your email address. Many keyservers never delete a
        key, and your name and address on it become public.
      </Text>
      <Select
        label="Keyserver"
        allowDeselect={false}
        comboboxProps={{ zIndex: 500 }}
        data={servers}
        value={server}
        onChange={setServer}
      />
      {result ? <Alert color={result.ok ? 'green' : 'red'}>{result.text}</Alert> : null}
      <Group justify="flex-end">
        <Button variant="default" onClick={close}>
          Close
        </Button>
        <Button loading={busy} disabled={!server} onClick={() => void publish()}>
          Publish
        </Button>
      </Group>
    </Stack>
  );
}

export const openPublish = (info: KeyInfo, servers: string[], email: string) =>
  open('Publish your public key', (close) => (
    <Publish info={info} servers={servers} email={email} close={close} />
  ));
