import { Button, Group, PasswordInput, Stack, Text } from '@mantine/core';
import { modals } from '@mantine/modals';
import type { PrivateKey } from 'openpgp';
import { useState } from 'react';
import { loadPgp } from '../../pgp/load';
import type { KeyInfo } from '../../pgp/types';
import { getUnlocked, rememberUnlocked } from '../../pgp/unlocked';

function UnlockForm({
  info,
  reason,
  onUnlock,
  onCancel,
}: {
  info: KeyInfo;
  reason: string;
  onUnlock: (key: PrivateKey) => void;
  onCancel: () => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const key = await (await loadPgp()).unlockKey(info.record.privateKey ?? '', passphrase);
      if (key) onUnlock(key);
      else setError('That is not the password of this key.');
    } catch {
      setError('This key could not be read.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Stack>
        <Text size="sm">
          {reason} Enter the password of your key {info.userIds[0] ?? ''}.
        </Text>
        <PasswordInput
          label="Key password"
          data-autofocus
          autoComplete="off"
          value={passphrase}
          error={error}
          onChange={(e) => setPassphrase(e.currentTarget.value)}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={!passphrase}>
            Unlock
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/**
 * The private key, asking for its password unless it is still unlocked. Null
 * if the user cancels. The password stays in the browser.
 */
export function unlockPrivateKey(
  info: KeyInfo,
  rememberMinutes: number,
  reason: string,
): Promise<PrivateKey | null> {
  const unlocked = getUnlocked(info.fingerprint);
  if (unlocked) return Promise.resolve(unlocked);
  return new Promise((resolve) => {
    const id = modals.open({
      title: 'Unlock your key',
      zIndex: 400,
      onClose: () => resolve(null),
      children: (
        <UnlockForm
          info={info}
          reason={reason}
          onCancel={() => modals.close(id)}
          onUnlock={(key) => {
            rememberUnlocked(info.fingerprint, key, rememberMinutes);
            // Before closing, which resolves with null.
            resolve(key);
            modals.close(id);
          }}
        />
      ),
    });
  });
}
