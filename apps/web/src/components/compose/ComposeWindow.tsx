import {
  MAX_SEND_ATTACHMENTS,
  MAX_SEND_ATTACHMENTS_BYTES,
  MAX_SEND_ATTACHMENT_BYTES,
  type PgpBody,
  type SaveDraft,
  type SendAttachment,
} from '@jmail/shared';
import {
  ActionIcon,
  Anchor,
  Box,
  Button,
  Group,
  Loader,
  Menu,
  Paper,
  Portal,
  Stack,
  TagsInput,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize2,
  IconDotsVertical,
  IconKey,
  IconMinus,
  IconPaperclip,
  IconTextSize,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as mailApi from '../../api/mail';
import { ApiError } from '../../api/client';
import { useContacts } from '../../hooks/useContacts';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useKeyring } from '../../hooks/useKeyring';
import { useSendMessage } from '../../hooks/useMail';
import { usePrefs, usePrefsLoaded } from '../../hooks/usePrefs';
import { defaultSecurity, keyFor, primaryKey } from '../../pgp/keyring';
import { loadPgp } from '../../pgp/load';
import type { EntityContent } from '../../pgp/mime';
import type { Security } from '../../pgp/types';
import {
  assembleHtml,
  assembleText,
  isValidAddress,
  mentionsAttachment,
  normalizeRecipient,
  textToHtml,
  type ComposeDraft,
  type ComposeFormat,
  type QuotedOriginal,
} from '../../utils/compose';
import {
  fetchAttachmentBase64,
  htmlToText,
  isBlankHtml,
  readFileBase64,
} from '../../utils/composeDom';
import { formatBytes } from '../../utils/format';
import { EncryptionNotice, SecurityToggles } from '../pgp/ComposeSecurity';
import { unlockPrivateKey } from '../pgp/unlock';
import { ComposeEditor, useComposeEditor } from './ComposeEditor';
import { QuotePreview } from './QuotePreview';
import './compose.css';

type ComposeAttachment = SendAttachment & { id: string };

interface FormState {
  to: string[];
  cc: string[];
  bcc: string[];
  showCc: boolean;
  showBcc: boolean;
  subject: string;
  format: ComposeFormat;
  bodyHtml: string;
  bodyText: string;
  quote: QuotedOriginal | null;
  replyPosition: 'above' | 'below';
  attachments: ComposeAttachment[];
  /** Chosen for this message; null follows the user's default. */
  security: Security | null;
}

/**
 * One compose "session": everything about the message being written that must
 * outlive a render. Saves and sends hold on to the session they belong to, so
 * starting a new message never mixes the two up.
 */
interface Session {
  draft: ComposeDraft;
  form: FormState;
  /** Bumped on every user change; compared with savedRev to know what's unsaved. */
  rev: number;
  savedRev: number;
  draftUid: number | null;
  /** True once sending has started (no more autosaves). */
  sending: boolean;
  discarded: boolean;
  /** The signed or encrypted body, made when Send was pressed. */
  pgp: PgpBody | null;
}

type WindowMode = 'normal' | 'minimized' | 'maximized';
type SaveStatus =
  { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; at: Date } | { kind: 'error' };

const AUTOSAVE_DELAY_MS = 4000;
const SEND_NOTIFICATION_ID = 'jmail-undo-send';

function formFromDraft(d: ComposeDraft): FormState {
  return {
    to: d.to,
    cc: d.cc,
    bcc: d.bcc,
    showCc: d.cc.length > 0,
    showBcc: d.bcc.length > 0,
    subject: d.subject,
    format: d.format,
    bodyHtml: d.bodyHtml,
    bodyText: d.bodyText,
    quote: d.quote,
    replyPosition: d.replyPosition,
    attachments: d.localAttachments.map((a) => ({ ...a, id: crypto.randomUUID() })),
    security: d.security,
  };
}

function newSession(draft: ComposeDraft): Session {
  return {
    draft,
    form: formFromDraft(draft),
    rev: 0,
    savedRev: 0,
    draftUid: draft.draftUid,
    sending: false,
    discarded: false,
    pgp: null,
  };
}

function cleanRecipients(values: string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const value = normalizeRecipient(raw);
    if (value && !out.some((v) => v.toLowerCase() === value.toLowerCase())) out.push(value);
  }
  return out;
}

/** What gets signed or encrypted: the whole body, with both text versions. */
function pgpContent(f: FormState): EntityContent {
  const html = f.format === 'html' ? assembleHtml(f) : null;
  return {
    html,
    text: html === null ? assembleText(f) : htmlToText(html),
    attachments: f.attachments,
  };
}

/**
 * The payload for saving or sending the session's message. With `pgp`, nothing
 * of the readable content is included.
 */
function payloadOf(session: Session, pgp: PgpBody | null = null): SaveDraft {
  const f = session.form;
  const d = session.draft;
  return {
    to: f.to,
    cc: f.cc,
    bcc: f.bcc,
    subject: f.subject,
    pgp,
    html: !pgp && f.format === 'html' ? assembleHtml(f) : null,
    // In HTML mode the server derives the plain-text part from the HTML.
    text: !pgp && f.format === 'text' ? assembleText(f) : '',
    attachments: pgp ? [] : f.attachments.map(({ id: _id, ...attachment }) => attachment),
    inReplyToUid: d.inReplyToUid,
    inReplyToFolder: d.inReplyToFolder,
    inReplyToMessageId: d.inReplyToMessageId,
    references: d.references,
    draftUid: session.draftUid,
  };
}

/** The text the user wrote themselves (no quote), for the attachment reminder. */
function ownText(f: FormState): string {
  return f.format === 'html' ? htmlToText(f.bodyHtml) : f.bodyText;
}

function hasContent(f: FormState): boolean {
  return (
    f.to.length + f.cc.length + f.bcc.length > 0 ||
    f.subject.trim() !== '' ||
    f.attachments.length > 0 ||
    (f.format === 'html' ? !isBlankHtml(f.bodyHtml) : f.bodyText.trim() !== '')
  );
}

function confirm(title: string, children: ReactNode, confirmLabel: string, danger = false) {
  return new Promise<boolean>((resolve) => {
    modals.openConfirmModal({
      title,
      children,
      labels: { confirm: confirmLabel, cancel: 'Cancel' },
      confirmProps: danger ? { color: 'red' } : undefined,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
      onClose: () => resolve(false),
      zIndex: 400,
    });
  });
}

export function ComposeWindow({
  opened,
  draft,
  onClose,
  onReopen,
}: {
  opened: boolean;
  /** A new object opens a new message; the same object keeps the current one. */
  draft: ComposeDraft;
  onClose: () => void;
  /** Show the window again with its current content (after "Undo" on send). */
  onReopen: () => void;
}) {
  const prefs = usePrefs();
  const isMobile = useIsMobile();
  const qc = useQueryClient();
  const send = useSendMessage();
  const contacts = useContacts();
  const keyring = useKeyring();
  const prefsLoaded = usePrefsLoaded();

  const sessionRef = useRef<Session>(newSession(draft));
  const [form, setFormState] = useState<FormState>(sessionRef.current.form);
  const [mode, setMode] = useState<WindowMode>('normal');
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ kind: 'idle' });
  const [loadingAttachments, setLoadingAttachments] = useState(false);
  const [isAttaching, setIsAttaching] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [dragging, setDragging] = useState(false);

  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const draftsUnavailable = useRef(false);
  const pendingSend = useRef<{ session: Session; timer: ReturnType<typeof setTimeout> } | null>(
    null,
  );
  const toInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const openedRef = useRef(opened);
  openedRef.current = opened;

  const contactOptions = useMemo(
    () =>
      (contacts.data?.contacts ?? []).map((contact) => ({
        value: contact.email,
        label: contact.displayName ? `${contact.displayName} <${contact.email}>` : contact.email,
      })),
    [contacts.data],
  );

  /** Applies a change to the current session; user changes schedule an autosave. */
  const update = useCallback((patch: Partial<FormState>, userChange = true) => {
    const session = sessionRef.current;
    session.form = { ...session.form, ...patch };
    if (userChange) session.rev += 1;
    setFormState(session.form);
  }, []);

  // ---- Signing and encryption -------------------------------------------------

  /** What applies to a message, and the user's own key for it. */
  const securityPlan = (f: FormState) => {
    const keys = keyring.data ?? [];
    const hasOwnKey = keys.some((info) => info.own);
    // Until these are loaded, a message could go out without the protection
    // the user has set as their default.
    const ready = prefsLoaded && keyring.isSuccess;
    const off = { sign: false, encrypt: false };
    const byDefault = ready && !hasOwnKey ? off : defaultSecurity(prefs.pgp.defaultMode);
    return {
      ready,
      hasOwnKey,
      security: f.security ?? byDefault,
      ownKey: primaryKey(keys, prefs.pgp),
    };
  };
  // For callbacks that outlive a render.
  const securityPlanRef = useRef(securityPlan);
  securityPlanRef.current = securityPlan;

  const plan = securityPlan(form);
  const missingKeys = plan.security.encrypt
    ? [...form.to, ...form.cc, ...form.bcc].filter((a) => !keyFor(a, keyring.data ?? []))
    : [];

  // ---- Drafts -------------------------------------------------------------

  const saveNow = useCallback((session: Session = sessionRef.current): Promise<void> => {
    const run = async () => {
      if (session.rev === session.savedRev || session.discarded || draftsUnavailable.current)
        return;
      const rev = session.rev;
      const current = () => session === sessionRef.current;
      if (current()) setSaveStatus({ kind: 'saving' });
      try {
        const { ready, security, ownKey } = securityPlanRef.current(session.form);
        let pgp: PgpBody | null = null;
        if (security.encrypt || !ready) {
          // Never store a readable copy of a message that will be encrypted.
          if (!ready || !ownKey) throw new Error('No key to encrypt the draft with');
          pgp = await (
            await loadPgp()
          ).protectBody(
            pgpContent(session.form),
            { sign: false, encrypt: true },
            { signingKey: null, recipients: [ownKey] },
          );
        }
        const res = await mailApi.saveDraft(payloadOf(session, pgp));
        session.draftUid = res.uid;
        session.savedRev = rev;
        if (current()) setSaveStatus({ kind: 'saved', at: new Date() });
        // Discarded while the save was in flight: remove what we just stored.
        if (session.discarded && res.uid) await mailApi.deleteDraft(res.uid).catch(() => {});
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          draftsUnavailable.current = true;
          notifications.show({ color: 'yellow', message: err.message });
        }
        if (current()) setSaveStatus({ kind: 'error' });
      }
    };
    saveChain.current = saveChain.current.then(run, run);
    return saveChain.current;
  }, []);

  const cancelAutosave = () => {
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = null;
  };

  // Autosave a few seconds after the last change.
  useEffect(() => {
    const session = sessionRef.current;
    if (session.rev === session.savedRev || session.sending || session.discarded) return;
    cancelAutosave();
    autosaveTimer.current = setTimeout(() => void saveNow(session), AUTOSAVE_DELAY_MS);
    return cancelAutosave;
  }, [form, saveNow, plan.ready]);

  const refreshLists = () => {
    void qc.invalidateQueries({ queryKey: ['messages'] });
    void qc.invalidateQueries({ queryKey: ['conversation'] });
    void qc.invalidateQueries({ queryKey: ['folders'] });
  };

  // ---- Editor ---------------------------------------------------------------

  const addFilesRef = useRef<(files: File[]) => void>(() => {});
  const editor = useComposeEditor({
    content: form.bodyHtml,
    placeholder: 'Write your message…',
    onChange: (bodyHtml) => update({ bodyHtml }),
    onAttachFiles: (files) => addFilesRef.current(files),
  });

  // ---- Sending --------------------------------------------------------------

  const deliver = useCallback(
    (session: Session) => {
      if (pendingSend.current?.session === session) {
        clearTimeout(pendingSend.current.timer);
        pendingSend.current = null;
      }
      notifications.hide(SEND_NOTIFICATION_ID);
      const body = payloadOf(session, session.pgp);
      send.mutate(body, {
        onSuccess: () => {
          notifications.show({ color: 'green', message: 'Message sent.' });
        },
        onError: (err) => {
          const message = err instanceof ApiError ? err.message : 'Failed to send message.';
          // Put the message back in front of the user, unless they've moved on.
          if (session === sessionRef.current && !openedRef.current) {
            session.sending = false;
            session.pgp = null;
            onReopen();
            notifications.show({ color: 'red', title: 'Not sent', message });
          } else {
            notifications.show({
              color: 'red',
              title: 'Not sent',
              message: session.draftUid ? `${message} It is saved in Drafts.` : message,
            });
          }
        },
      });
    },
    [send, onReopen],
  );

  const undoSend = useCallback(() => {
    const pending = pendingSend.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingSend.current = null;
    notifications.hide(SEND_NOTIFICATION_ID);
    pending.session.sending = false;
    pending.session.pgp = null;
    onReopen();
    // Sending stopped the autosave; keep the draft up to date again.
    autosaveTimer.current = setTimeout(() => void saveNow(pending.session), AUTOSAVE_DELAY_MS);
  }, [onReopen, saveNow]);

  // ---- Opening a message ------------------------------------------------------

  useEffect(() => {
    if (sessionRef.current.draft === draft) return;
    // A send waiting out its undo delay goes now; it can no longer be undone.
    if (pendingSend.current) deliver(pendingSend.current.session);
    // Keep unsaved work of the message being replaced.
    const old = sessionRef.current;
    if (old.rev > old.savedRev && !old.sending && !old.discarded) {
      cancelAutosave();
      void saveNow(old).then(refreshLists);
    }

    const session = newSession(draft);
    sessionRef.current = session;
    setFormState(session.form);
    setSaveStatus({ kind: 'idle' });
    setMode('normal');
    editor?.commands.setContent(draft.bodyHtml, { emitUpdate: false });

    // Start where the user will type: the To field for a new message, else the
    // top of the text. Next frame, so the window is visible.
    requestAnimationFrame(() => {
      if (session !== sessionRef.current) return;
      if (draft.to.length === 0 && !draft.draftUid) toInputRef.current?.focus();
      else if (draft.format === 'text') {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(0, 0);
      } else editor?.commands.focus('start');
    });

    // Forwarded or resumed attachments: download them so they are sent along.
    const source = draft.sourceAttachments;
    if (source) {
      setLoadingAttachments(true);
      void Promise.allSettled(
        source.parts.map(async (part) => ({
          id: crypto.randomUUID(),
          filename: part.filename ?? 'attachment',
          contentType: part.contentType,
          size: part.size,
          contentBase64: await fetchAttachmentBase64(source.folder, source.uid, part.partId),
        })),
      ).then((results) => {
        if (session !== sessionRef.current) return;
        const loaded = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
        if (loaded.length < results.length) {
          notifications.show({ color: 'red', message: 'Some attachments could not be included.' });
        }
        // Not a user change: a forward with nothing typed isn't worth a draft.
        update({ attachments: [...session.form.attachments, ...loaded] }, false);
        setLoadingAttachments(false);
      });
    } else {
      setLoadingAttachments(false);
    }
    // `editor` is created once; deliver/saveNow/update are stable.
  }, [draft]);

  // Warn before leaving the page with unsaved changes or a send still pending.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const s = sessionRef.current;
      if (pendingSend.current || (s.rev > s.savedRev && !s.discarded && !s.sending)) {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // ---- Attachments ------------------------------------------------------------

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const current = sessionRef.current.form.attachments;
    if (current.length + files.length > MAX_SEND_ATTACHMENTS) {
      notifications.show({
        color: 'red',
        message: `Attach up to ${MAX_SEND_ATTACHMENTS} files per message.`,
      });
      return;
    }
    const oversized = files.find((file) => file.size > MAX_SEND_ATTACHMENT_BYTES);
    if (oversized) {
      notifications.show({
        color: 'red',
        message: `${oversized.name} is larger than ${formatBytes(MAX_SEND_ATTACHMENT_BYTES)}.`,
      });
      return;
    }
    const total =
      current.reduce((sum, a) => sum + a.size, 0) + files.reduce((sum, f) => sum + f.size, 0);
    if (total > MAX_SEND_ATTACHMENTS_BYTES) {
      notifications.show({
        color: 'red',
        message: `Attachments can total up to ${formatBytes(MAX_SEND_ATTACHMENTS_BYTES)}.`,
      });
      return;
    }

    setIsAttaching(true);
    try {
      const encoded = await Promise.all(
        files.map(async (file) => ({
          id: crypto.randomUUID(),
          filename: file.name,
          contentType: file.type || 'application/octet-stream',
          size: file.size,
          contentBase64: await readFileBase64(file),
        })),
      );
      update({ attachments: [...sessionRef.current.form.attachments, ...encoded] });
    } catch {
      notifications.show({ color: 'red', message: 'Failed to attach one or more files.' });
    } finally {
      setIsAttaching(false);
    }
  };
  addFilesRef.current = (files) => void addFiles(files);

  const attachPublicKey = () => {
    const { ownKey } = securityPlan(form);
    if (!ownKey) {
      notifications.show({ message: 'Create or import a key in Settings → Encryption first.' });
      return;
    }
    const name = `OpenPGP_0x${ownKey.fingerprint.slice(-16).toUpperCase()}.asc`;
    void addFiles([new File([ownKey.record.publicKey], name, { type: 'application/pgp-keys' })]);
  };

  // ---- Actions ------------------------------------------------------------------

  const close = () => {
    const session = sessionRef.current;
    cancelAutosave();
    if (session.rev > session.savedRev && hasContent(session.form)) {
      void saveNow(session).then(() => {
        if (session.savedRev === session.rev && !draftsUnavailable.current) {
          notifications.show({ message: 'Draft saved.' });
        }
        refreshLists();
      });
    } else if (session.draftUid) {
      refreshLists();
    }
    onClose();
  };

  const discard = async () => {
    const session = sessionRef.current;
    if (hasContent(session.form) || session.draftUid) {
      const ok = await confirm(
        'Discard this message?',
        'Your draft will be deleted.',
        'Discard',
        true,
      );
      if (!ok) return;
    }
    cancelAutosave();
    session.discarded = true;
    onClose();
    await saveChain.current;
    if (session.draftUid) {
      await mailApi.deleteDraft(session.draftUid).catch(() => {});
      refreshLists();
    }
  };

  /** Signs and encrypts the message as chosen; false if it can't be sent like this. */
  const protect = async (session: Session): Promise<boolean> => {
    session.pgp = null;
    const f = session.form;
    const fail = (message: string) => {
      notifications.show({ color: 'red', title: 'Not sent', message });
      return false;
    };
    const { ready, security, ownKey } = securityPlanRef.current(f);
    if (!ready) return fail('Your keys and settings are still loading. Try again in a moment.');
    if (!security.sign && !security.encrypt) return true;
    if (!ownKey) {
      return fail(
        'None of your keys can be used. Check them in Settings → Encryption, or turn off signing and encryption for this message.',
      );
    }
    const keys = [...f.to, ...f.cc, ...f.bcc].map((a) => keyFor(a, keyring.data ?? []));
    if (security.encrypt && keys.some((key) => !key)) {
      return fail('Some recipients have no key. Find their keys, or turn off encryption.');
    }
    setPreparing(true);
    try {
      const signingKey = security.sign
        ? await unlockPrivateKey(ownKey, prefs.pgp.rememberMinutes, 'This message will be signed.')
        : null;
      if (security.sign && !signingKey) return false;
      // Encrypting to ourselves too keeps the copy in Sent readable.
      const recipients = new Map(
        [ownKey, ...keys.filter((key) => key !== null)].map((key) => [key.fingerprint, key]),
      );
      session.pgp = await (
        await loadPgp()
      ).protectBody(pgpContent(f), security, {
        signingKey,
        recipients: [...recipients.values()],
        hideRecipients: f.bcc.length > 0,
      });
      return true;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return fail(`The message could not be signed or encrypted. ${reason}`);
    } finally {
      setPreparing(false);
    }
  };

  const submit = async () => {
    const session = sessionRef.current;
    if (session.sending || preparing) return;
    const f = session.form;
    const all = [...f.to, ...f.cc, ...f.bcc];
    if (all.length === 0) {
      notifications.show({ color: 'red', message: 'Add at least one recipient.' });
      return;
    }
    const invalid = all.filter((a) => !isValidAddress(a));
    if (invalid.length) {
      notifications.show({
        color: 'red',
        message: `Check ${invalid.length === 1 ? 'this address' : 'these addresses'}: ${invalid.join(', ')}`,
      });
      return;
    }
    if (f.to.length === 0) {
      // SMTP is fine with Cc/Bcc only, but the API wants a To; use the first Cc/Bcc.
      update({
        to: [all[0]!],
        cc: f.cc.filter((a) => a !== all[0]),
        bcc: f.bcc.filter((a) => a !== all[0]),
      });
    }
    if (loadingAttachments) {
      notifications.show({ message: 'Still adding attachments, try again in a moment.' });
      return;
    }
    if (f.attachments.length === 0 && mentionsAttachment(ownText(f))) {
      const ok = await confirm(
        'Forgot an attachment?',
        'Your message mentions an attachment, but nothing is attached.',
        'Send anyway',
      );
      if (!ok) return;
    }
    if (!f.subject.trim()) {
      const ok = await confirm('Send without a subject?', 'This message has no subject.', 'Send');
      if (!ok) return;
    }

    if (!(await protect(session))) return;
    session.sending = true;
    cancelAutosave();
    onClose();
    // Wait for a save in flight, so the draft it creates is removed after sending.
    await saveChain.current;

    const seconds = prefs.compose.undoSendSeconds;
    if (!seconds) {
      deliver(session);
      return;
    }
    pendingSend.current = {
      session,
      timer: setTimeout(() => deliver(session), seconds * 1000),
    };
    notifications.show({
      id: SEND_NOTIFICATION_ID,
      autoClose: seconds * 1000,
      withCloseButton: false,
      message: (
        <Group justify="space-between" wrap="nowrap">
          <Text size="sm">Sending…</Text>
          <Group gap="xs" wrap="nowrap">
            <Anchor component="button" size="sm" fw={600} onClick={undoSend}>
              Undo
            </Anchor>
            <Anchor component="button" size="sm" c="dimmed" onClick={() => deliver(session)}>
              Send now
            </Anchor>
          </Group>
        </Group>
      ),
    });
  };

  const switchFormat = async (next: ComposeFormat) => {
    const f = sessionRef.current.form;
    if (next === f.format) return;
    if (next === 'text') {
      if (!isBlankHtml(f.bodyHtml)) {
        const ok = await confirm(
          'Switch to plain text?',
          'Formatting and inline images in your message will be removed.',
          'Switch',
        );
        if (!ok) return;
      }
      update({ format: 'text', bodyText: htmlToText(f.bodyHtml) });
    } else {
      const bodyHtml = textToHtml(f.bodyText) || '<p></p>';
      editor?.commands.setContent(bodyHtml, { emitUpdate: false });
      update({ format: 'html', bodyHtml });
    }
  };

  // ---- Layout -------------------------------------------------------------------

  const effectiveMode: WindowMode = isMobile ? 'maximized' : mode;
  const minimized = effectiveMode === 'minimized';
  const isForward = !!draft.sourceAttachments || /^(fwd?|fw):/i.test(draft.subject);
  const title =
    form.subject.trim() ||
    (draft.inReplyToUid ? 'Reply' : isForward && form.quote ? 'Forward' : 'New message');

  const panelStyle: React.CSSProperties = isMobile
    ? { position: 'fixed', inset: 0 }
    : effectiveMode === 'maximized'
      ? { position: 'fixed', top: 32, bottom: 32, left: '6vw', right: '6vw' }
      : minimized
        ? { position: 'fixed', bottom: 0, right: 24, width: 320 }
        : {
            position: 'fixed',
            bottom: 0,
            right: 24,
            width: 'min(680px, calc(100vw - 48px))',
            height: 'min(720px, calc(100vh - 64px))',
          };

  const totalSize = form.attachments.reduce((sum, a) => sum + a.size, 0);
  const statusText =
    saveStatus.kind === 'saving'
      ? 'Saving…'
      : saveStatus.kind === 'saved'
        ? `Draft saved ${saveStatus.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
        : saveStatus.kind === 'error'
          ? 'Draft not saved'
          : '';

  const quoteBlock = form.quote ? (
    <QuotePreview
      key={`${sessionRef.current.draft.inReplyToUid ?? 'q'}-${form.format}`}
      quote={form.quote}
      format={form.format}
      forward={isForward}
      onRemove={() => update({ quote: null })}
    />
  ) : null;
  const quoteFirst = form.replyPosition === 'below';

  const recipientField = (
    label: string,
    value: string[],
    key: 'to' | 'cc' | 'bcc',
    rightSection?: ReactNode,
  ) => (
    <TagsInput
      ref={key === 'to' ? toInputRef : undefined}
      aria-label={label}
      leftSection={
        <Text size="sm" c="dimmed">
          {label}
        </Text>
      }
      leftSectionWidth={44}
      rightSection={rightSection}
      rightSectionWidth={rightSection ? 84 : undefined}
      rightSectionPointerEvents="all"
      variant="unstyled"
      data={contactOptions}
      value={value}
      onChange={(next) => update({ [key]: cleanRecipients(next) })}
      splitChars={[',', ';']}
      acceptValueOnBlur
      comboboxProps={{ zIndex: 400 }}
      styles={{ input: { borderBottom: '1px solid var(--mantine-color-default-border)' } }}
    />
  );

  return (
    <Portal>
      {effectiveMode === 'maximized' && !isMobile && opened ? (
        <Box
          onClick={() => setMode('normal')}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 199 }}
        />
      ) : null}
      <Paper
        shadow="xl"
        withBorder
        radius={isMobile ? 0 : 'md'}
        role="dialog"
        aria-label={title}
        style={{
          ...panelStyle,
          zIndex: 200,
          display: opened ? 'flex' : 'none',
          flexDirection: 'column',
          overflow: 'hidden',
          borderBottomLeftRadius: isMobile || effectiveMode === 'maximized' ? undefined : 0,
          borderBottomRightRadius: isMobile || effectiveMode === 'maximized' ? undefined : 0,
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void submit();
          } else if (e.key === 'Escape' && effectiveMode === 'maximized' && !isMobile) {
            setMode('normal');
          }
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          setDragging(false);
          // The editor already took images dropped into it.
          if (e.defaultPrevented) return;
          if (e.dataTransfer.files.length) {
            e.preventDefault();
            void addFiles(Array.from(e.dataTransfer.files));
          }
        }}
      >
        {/* Title bar */}
        <Group
          justify="space-between"
          wrap="nowrap"
          px="sm"
          py={6}
          bg="var(--mantine-color-default-hover)"
          style={{ cursor: minimized ? 'pointer' : undefined, flexShrink: 0 }}
          onClick={minimized ? () => setMode('normal') : undefined}
        >
          <Text size="sm" fw={600} truncate>
            {title}
          </Text>
          <Group gap={2} wrap="nowrap" onClick={(e) => e.stopPropagation()}>
            {!isMobile ? (
              <>
                <Tooltip label={minimized ? 'Restore' : 'Minimize'}>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={minimized ? 'Restore' : 'Minimize'}
                    onClick={() => setMode(minimized ? 'normal' : 'minimized')}
                  >
                    <IconMinus size={16} />
                  </ActionIcon>
                </Tooltip>
                <Tooltip label={effectiveMode === 'maximized' ? 'Exit full screen' : 'Full screen'}>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={effectiveMode === 'maximized' ? 'Exit full screen' : 'Full screen'}
                    onClick={() => setMode(effectiveMode === 'maximized' ? 'normal' : 'maximized')}
                  >
                    {effectiveMode === 'maximized' ? (
                      <IconArrowsDiagonalMinimize2 size={16} />
                    ) : (
                      <IconArrowsDiagonal size={16} />
                    )}
                  </ActionIcon>
                </Tooltip>
              </>
            ) : null}
            <Tooltip label="Save draft and close">
              <ActionIcon variant="subtle" color="gray" aria-label="Close" onClick={close}>
                <IconX size={16} />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>

        {/* Body: hidden, not unmounted, while minimized so nothing is lost. */}
        <Box
          style={{
            display: minimized ? 'none' : 'flex',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
            position: 'relative',
          }}
        >
          <Stack gap={0} px="sm" style={{ flexShrink: 0 }}>
            {recipientField(
              'To',
              form.to,
              'to',
              <Group gap={6} wrap="nowrap" pr={4}>
                {!form.showCc ? (
                  <Anchor
                    component="button"
                    size="sm"
                    onClick={() => update({ showCc: true }, false)}
                  >
                    Cc
                  </Anchor>
                ) : null}
                {!form.showBcc ? (
                  <Anchor
                    component="button"
                    size="sm"
                    onClick={() => update({ showBcc: true }, false)}
                  >
                    Bcc
                  </Anchor>
                ) : null}
              </Group>,
            )}
            {form.showCc ? recipientField('Cc', form.cc, 'cc') : null}
            {form.showBcc ? recipientField('Bcc', form.bcc, 'bcc') : null}
            <TextInput
              aria-label="Subject"
              placeholder="Subject"
              variant="unstyled"
              spellCheck={prefs.compose.spellcheck !== 'off'}
              value={form.subject}
              onChange={(e) => update({ subject: e.currentTarget.value })}
              styles={{ input: { borderBottom: '1px solid var(--mantine-color-default-border)' } }}
            />
          </Stack>

          {plan.security.encrypt ? (
            <EncryptionNotice
              missing={missingKeys}
              onTurnOff={() => update({ security: { ...plan.security, encrypt: false } })}
            />
          ) : null}

          <Box px="sm" py="xs" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            <Stack gap="sm">
              {quoteFirst ? quoteBlock : null}
              <Box
                className="jmail-compose-editor"
                style={{ display: form.format === 'html' ? undefined : 'none' }}
              >
                <ComposeEditor
                  editor={editor}
                  minHeight={effectiveMode === 'maximized' ? 320 : 200}
                />
              </Box>
              {form.format === 'text' ? (
                <Textarea
                  ref={textareaRef}
                  aria-label="Message"
                  placeholder="Write your message…"
                  autosize
                  minRows={10}
                  variant="unstyled"
                  spellCheck={prefs.compose.spellcheck !== 'off'}
                  value={form.bodyText}
                  onChange={(e) => update({ bodyText: e.currentTarget.value })}
                  styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
                />
              ) : null}
              {!quoteFirst ? quoteBlock : null}

              {form.attachments.length > 0 || loadingAttachments ? (
                <Stack gap={4}>
                  {form.attachments.map((attachment) => (
                    <Paper key={attachment.id} withBorder px="sm" py={4} radius="sm">
                      <Group justify="space-between" gap="sm" wrap="nowrap">
                        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                          <IconPaperclip size={16} />
                          <Text size="sm" truncate>
                            {attachment.filename}
                          </Text>
                          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                            {formatBytes(attachment.size)}
                          </Text>
                        </Group>
                        <ActionIcon
                          size="sm"
                          variant="subtle"
                          color="gray"
                          aria-label={`Remove ${attachment.filename}`}
                          onClick={() =>
                            update({
                              attachments: sessionRef.current.form.attachments.filter(
                                (item) => item.id !== attachment.id,
                              ),
                            })
                          }
                        >
                          <IconX size={14} />
                        </ActionIcon>
                      </Group>
                    </Paper>
                  ))}
                  {loadingAttachments ? (
                    <Group gap="xs">
                      <Loader size="xs" />
                      <Text size="sm" c="dimmed">
                        Adding attachments…
                      </Text>
                    </Group>
                  ) : (
                    <Text size="xs" c="dimmed">
                      {form.attachments.length} file{form.attachments.length === 1 ? '' : 's'} ·{' '}
                      {formatBytes(totalSize)}
                    </Text>
                  )}
                </Stack>
              ) : null}
            </Stack>
          </Box>

          {/* Footer */}
          <Group
            justify="space-between"
            wrap="nowrap"
            px="sm"
            py="xs"
            style={{ borderTop: '1px solid var(--mantine-color-default-border)', flexShrink: 0 }}
          >
            <Group gap="xs" wrap="nowrap">
              <Tooltip label="Send (Ctrl+Enter)">
                <Button
                  onClick={() => void submit()}
                  loading={send.isPending || preparing}
                  disabled={isAttaching}
                >
                  Send
                </Button>
              </Tooltip>
              <Tooltip label="Attach files">
                <ActionIcon
                  component="label"
                  size="lg"
                  variant="subtle"
                  color="gray"
                  aria-label="Attach files"
                  loading={isAttaching}
                >
                  <IconPaperclip size={18} />
                  <input
                    type="file"
                    multiple
                    hidden
                    onChange={(event) => {
                      void addFiles(Array.from(event.currentTarget.files ?? []));
                      event.currentTarget.value = '';
                    }}
                  />
                </ActionIcon>
              </Tooltip>
              <SecurityToggles
                security={plan.security}
                available={plan.hasOwnKey}
                onChange={(security) => update({ security })}
              />
              <Menu position="top-start" withinPortal zIndex={400}>
                <Menu.Target>
                  <ActionIcon size="lg" variant="subtle" color="gray" aria-label="More options">
                    <IconDotsVertical size={18} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    leftSection={<IconTextSize size={16} />}
                    onClick={() => void switchFormat(form.format === 'html' ? 'text' : 'html')}
                  >
                    {form.format === 'html' ? 'Switch to plain text' : 'Switch to formatted text'}
                  </Menu.Item>
                  <Menu.Item leftSection={<IconKey size={16} />} onClick={attachPublicKey}>
                    Attach my public key
                  </Menu.Item>
                  {!form.showBcc ? (
                    <Menu.Item onClick={() => update({ showBcc: true }, false)}>Add Bcc</Menu.Item>
                  ) : null}
                </Menu.Dropdown>
              </Menu>
            </Group>
            <Group gap="xs" wrap="nowrap">
              <Text size="xs" c={saveStatus.kind === 'error' ? 'red' : 'dimmed'} truncate>
                {statusText}
              </Text>
              <Tooltip label="Discard">
                <ActionIcon
                  size="lg"
                  variant="subtle"
                  color="gray"
                  aria-label="Discard"
                  onClick={() => void discard()}
                >
                  <IconTrash size={18} />
                </ActionIcon>
              </Tooltip>
            </Group>
          </Group>

          {dragging ? (
            <Box
              style={{
                position: 'absolute',
                inset: 8,
                border: '2px dashed var(--mantine-primary-color-filled)',
                borderRadius: 8,
                background: 'color-mix(in srgb, var(--mantine-color-body) 85%, transparent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                pointerEvents: 'none',
              }}
            >
              <Text fw={600}>Drop files to attach</Text>
            </Box>
          ) : null}
        </Box>
      </Paper>
    </Portal>
  );
}
