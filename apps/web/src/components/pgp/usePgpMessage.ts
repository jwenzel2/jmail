import type { MessageDetail } from '@jmail/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { messageSourceUrl } from '../../api/mail';
import { useKeyring } from '../../hooks/useKeyring';
import { usePrefs } from '../../hooks/usePrefs';
import { loadPgp } from '../../pgp/load';
import { inlinePgp } from '../../pgp/mime';
import type { KeyInfo, OpenedPgp, ReadMessage } from '../../pgp/types';
import { getUnlocked } from '../../pgp/unlocked';
import { unlockPrivateKey } from './unlock';

export interface PgpMessageState {
  kind: 'signed' | 'encrypted' | null;
  busy: boolean;
  error: string | null;
  opened: OpenedPgp | null;
  /** Asks for the key's password and decrypts. */
  decrypt: () => void;
  /** What to show in place of the message. */
  view: ReadMessage;
}

async function fetchSource(message: MessageDetail): Promise<Uint8Array> {
  const res = await fetch(messageSourceUrl(message.folder, message.uid), {
    credentials: 'include',
  });
  if (!res.ok) throw new Error('The message could not be downloaded.');
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Decrypts or verifies an OpenPGP message in the browser. Signatures are checked
 * right away; decrypting waits for the user unless their key is unlocked.
 */
export function usePgpMessage(message: MessageDetail, disableLinks: boolean): PgpMessageState {
  const kind = message.pgp ?? inlinePgp(message.text);
  const id = `${message.folder}:${message.uid}`;
  const { data: keyring } = useKeyring();
  const { rememberMinutes } = usePrefs().pgp;
  const [state, setState] = useState<{
    id: string;
    busy: boolean;
    error: string | null;
    content: { html: string | null; text: string | null; opened: OpenedPgp } | null;
  }>({ id, busy: false, error: null, content: null });
  // Results belong to one message; ignore those of the one shown before.
  const current = state.id === id ? state : { id, busy: false, error: null, content: null };
  const source = useRef<{ id: string; bytes: Promise<Uint8Array> } | null>(null);
  const latest = useRef(id);
  latest.current = id;

  const open = useCallback(
    async (keys: KeyInfo[], ask: boolean) => {
      const update = (patch: Partial<typeof state>) => {
        if (latest.current !== id) return;
        setState((prev) => ({
          ...(prev.id === id ? prev : { busy: false, error: null, content: null }),
          ...patch,
          id,
        }));
      };
      update({ busy: true, error: null });
      try {
        const pgp = await loadPgp();
        if (message.pgp && source.current?.id !== id) {
          source.current = { id, bytes: fetchSource(message) };
        }
        const input =
          message.pgp && source.current
            ? { source: await source.current.bytes }
            : { inline: message.text ?? '' };
        const content = await pgp.openMessage(
          input,
          keys,
          async (candidates) => {
            const unlocked = candidates.flatMap((c) => getUnlocked(c.fingerprint) ?? []);
            if (unlocked.length) return unlocked;
            const [first] = candidates;
            if (!ask || !first) return null;
            const key = await unlockPrivateKey(
              first,
              rememberMinutes,
              'This message is encrypted.',
            );
            return key && [key];
          },
          disableLinks,
        );
        update(content ? { busy: false, content } : { busy: false });
      } catch (err) {
        source.current = null;
        update({ busy: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
    // A message's content never changes under the same folder and UID.
    [id, rememberMinutes, disableLinks],
  );

  // Also runs again when keys were added, which can settle an unknown signature.
  useEffect(() => {
    if (!kind || !keyring) return;
    if (kind === 'encrypted' && !keyring.some((k) => k.own && getUnlocked(k.fingerprint))) return;
    void open(keyring, false);
  }, [kind, keyring, open]);

  const { content } = current;
  const view = useMemo<ReadMessage>(() => {
    if (content) return { ...message, ...content, attachments: [] };
    // Nothing of an encrypted message is worth showing before it is decrypted.
    if (kind === 'encrypted') return { ...message, html: null, text: null, attachments: [] };
    return message;
  }, [message, content, kind]);

  return {
    kind,
    busy: current.busy,
    error: current.error,
    opened: content?.opened ?? null,
    decrypt: () => void (keyring && open(keyring, true)),
    view,
  };
}
