import type {
  FolderRole,
  MailFolder,
  MessageDetail,
  MessageListFilter,
  MessageListSort,
  UserPrefs,
} from '@jmail/shared';
import { modals } from '@mantine/modals';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import * as mailApi from '../api/mail';
import { EMPTY_DRAFT, type ComposeDraft } from '../components/ComposeModal';
import type { RowAction } from '../components/MessageList';
import { newMessageBody, respondBody } from '../utils/compose';
import { formatAddressFull, formatFullDate, type DateDisplayPrefs } from '../utils/format';
import { openMessagePopup } from '../utils/windows';
import { useFolders, useMessage, useMessageAction, useMessages, useSearch } from './useMail';
import { usePrefs, usePrefsLoaded } from './usePrefs';

function quote(m: MessageDetail, dates: DateDisplayPrefs): string {
  const intro = `On ${formatFullDate(m.date, dates)}, ${m.from.map(formatAddressFull).join(', ')} wrote:`;
  const quoted = (m.text ?? '')
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');
  return `${intro}\n${quoted}`;
}

function replyDraft(m: MessageDetail, prefs: UserPrefs): ComposeDraft {
  return {
    to: m.replyTo.length
      ? m.replyTo.map((a) => a.address).join(', ')
      : m.from.map((a) => a.address).join(', '),
    cc: '',
    subject: m.subject.startsWith('Re:') ? m.subject : `Re: ${m.subject}`,
    body: respondBody(quote(m, prefs.appearance), prefs.compose),
    inReplyToUid: m.uid,
    inReplyToFolder: m.folder,
  };
}

function forwardDraft(m: MessageDetail, prefs: UserPrefs): ComposeDraft {
  return {
    ...EMPTY_DRAFT,
    subject: m.subject.startsWith('Fwd:') ? m.subject : `Fwd: ${m.subject}`,
    body: respondBody(
      `---------- Forwarded message ----------\n${quote(m, prefs.appearance)}`,
      prefs.compose,
    ),
  };
}

/**
 * Centralizes all mailbox state and actions (folder/search/filter/sort/paging,
 * reading, compose, single-message + bulk actions, and multi-select). Shared by
 * the desktop and mobile mailbox shells so both behave identically.
 */
export function useMailbox() {
  const prefs = usePrefs();
  const prefsLoaded = usePrefsLoaded();
  const [params, setParams] = useSearchParams();
  const [folder, setFolder] = useState('INBOX');
  const [selectedUid, setSelectedUid] = useState<number | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<MessageListFilter>('all');
  const [sort, setSort] = useState<MessageListSort>('dateDesc');
  const [page, setPage] = useState(1);
  const [compose, setCompose] = useState<{ opened: boolean; draft: ComposeDraft }>({
    opened: false,
    draft: EMPTY_DRAFT,
  });

  // Multi-select. `allMatching` marks that selection spans every matching
  // message in the folder (not just the current page), so the "select all"
  // banner can offer it and reflect it.
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [allMatching, setAllMatching] = useState(false);

  const pageSize = prefs.mailbox.pageSize;
  const qc = useQueryClient();
  const folders = useFolders();
  const browse = useMessages(folder, page, pageSize, filter, sort);
  const searching = useSearch(folder, search, page, pageSize, filter, sort);
  const active = search.trim() ? searching : browse;
  // With a mark-as-read delay (or "never"), fetch without setting \Seen and
  // mark it read from the timer below instead.
  const markReadDelay = prefs.reading.markReadDelaySec;
  const message = useMessage(
    selectedUid !== null ? folder : null,
    selectedUid,
    markReadDelay !== 0,
  );
  const action = useMessageAction();

  // Apply the saved default sort once the stored prefs arrive.
  const appliedDefaultSort = useRef(false);
  useEffect(() => {
    if (!prefsLoaded || appliedDefaultSort.current) return;
    appliedDefaultSort.current = true;
    setSort(prefs.mailbox.defaultSort);
  }, [prefsLoaded, prefs.mailbox.defaultSort]);

  // Delayed mark-as-read: only if the same message is still open when it fires.
  const { mutate: mutateAction } = action;
  const shown = message.data;
  useEffect(() => {
    if (!shown || shown.seen || markReadDelay <= 0) return;
    const timer = window.setTimeout(() => {
      mutateAction({ folder: shown.folder, uids: [shown.uid], action: 'markSeen' });
      qc.setQueryData<MessageDetail>(['message', shown.folder, shown.uid], (m) =>
        m ? { ...m, seen: true } : m,
      );
    }, markReadDelay * 1000);
    return () => window.clearTimeout(timer);
  }, [shown, markReadDelay, mutateAction, qc]);

  const messages = useMemo(() => active.data?.messages ?? [], [active.data?.messages]);
  const total = active.data?.total ?? 0;

  // Apply a ?compose=<addr> query param (e.g. mailto links) once.
  useEffect(() => {
    const recipient = params.get('compose');
    if (!recipient) return;
    setCompose({
      opened: true,
      draft: { ...EMPTY_DRAFT, to: recipient, body: newMessageBody(prefs.compose) },
    });
    setParams({}, { replace: true });
  }, [params, setParams, prefs.compose]);

  // Refresh unread counts after a message is opened (server marks it \Seen).
  useEffect(() => {
    if (message.data) {
      void qc.invalidateQueries({ queryKey: ['folders'] });
      void qc.invalidateQueries({ queryKey: ['messages'] });
    }
  }, [message.data?.uid, message.data?.folder, qc, message.data]);

  useEffect(() => {
    setPage(1);
  }, [pageSize]);

  // Clamp page if the total shrank below the current page.
  useEffect(() => {
    if (active.data?.total === undefined) return;
    const maxPage = Math.max(1, Math.ceil(active.data.total / pageSize));
    if (page > maxPage) setPage(maxPage);
  }, [active.data?.total, page, pageSize]);

  const clearSelection = useCallback(() => {
    setSelected(new Set());
    setAllMatching(false);
  }, []);

  // Selection is scoped to the current result set: any change to what's being
  // listed clears it so a bulk action can never hit messages the user can't see.
  useEffect(() => {
    clearSelection();
  }, [folder, filter, sort, search, clearSelection]);

  const selectFolder = (path: string) => {
    setFolder(path);
    setSelectedUid(null);
    setPage(1);
    setSearch('');
    setSearchInput('');
  };

  const submitSearch = () => {
    setSearch(searchInput);
    setSelectedUid(null);
    setPage(1);
  };

  const selectFilter = (next: MessageListFilter) => {
    setFilter(next);
    setSelectedUid(null);
    setPage(1);
  };

  const selectSort = (next: MessageListSort) => {
    setSort(next);
    setSelectedUid(null);
    setPage(1);
  };

  const openCompose = (draft: ComposeDraft) => setCompose({ opened: true, draft });
  const closeCompose = () => setCompose((c) => ({ ...c, opened: false }));
  const openNewCompose = () => openCompose({ ...EMPTY_DRAFT, body: newMessageBody(prefs.compose) });
  const openReply = (m: MessageDetail) => openCompose(replyDraft(m, prefs));
  const openForward = (m: MessageDetail) => openCompose(forwardDraft(m, prefs));

  /** Runs `run` now, or after confirmation when "Confirm before deleting" is on. */
  const confirmDelete = (count: number, run: () => void) => {
    if (!prefs.mailbox.confirmDelete) {
      run();
      return;
    }
    modals.openConfirmModal({
      title: count === 1 ? 'Delete message?' : `Delete ${count} messages?`,
      children:
        currentFolderRole === 'trash'
          ? `${count === 1 ? 'It' : 'They'} will be deleted permanently.`
          : `${count === 1 ? 'It' : 'They'} will be moved to Trash.`,
      labels: { confirm: 'Delete', cancel: 'Cancel' },
      confirmProps: { color: 'red' },
      onConfirm: run,
    });
  };
  const openMessageWindow = (uid: number) =>
    openMessagePopup(mailApi.messageWindowUrl(folder, uid));

  const onRowAction = (uid: number, act: RowAction) => {
    const run = () => {
      action.mutate({ folder, uids: [uid], action: act });
      if (act === 'delete' && selectedUid === uid) setSelectedUid(null);
    };
    if (act === 'delete') confirmDelete(1, run);
    else run();
  };

  const onDelete = (m: MessageDetail) =>
    confirmDelete(1, () => {
      action.mutate({ folder: m.folder, uids: [m.uid], action: 'delete' });
      setSelectedUid(null);
    });

  const onMarkSpam = (m: MessageDetail) => {
    action.mutate({ folder: m.folder, uids: [m.uid], action: 'markSpam' });
    setSelectedUid(null);
  };

  const onNotSpam = (m: MessageDetail) => {
    action.mutate({ folder: m.folder, uids: [m.uid], action: 'notSpam' });
    setSelectedUid(null);
  };

  // ── Selection helpers ─────────────────────────────────────────────────────
  const pageUids = useMemo(() => messages.map((m) => m.uid), [messages]);
  const pageAllSelected = pageUids.length > 0 && pageUids.every((u) => selected.has(u));
  const pageSomeSelected = pageUids.some((u) => selected.has(u));

  const toggleOne = (uid: number) => {
    setAllMatching(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const togglePage = () => {
    setAllMatching(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (pageAllSelected) pageUids.forEach((u) => next.delete(u));
      else pageUids.forEach((u) => next.add(u));
      return next;
    });
  };

  const selectAllMatching = async () => {
    const { uids } = await mailApi.getMessageUids(folder, filter, search.trim());
    setSelected(new Set(uids));
    setAllMatching(true);
  };

  // ── Bulk actions over the current selection ───────────────────────────────
  const runBulk = (
    act: 'markSeen' | 'markUnseen' | 'delete' | 'move' | 'markSpam' | 'notSpam',
    targetFolder?: string,
  ) => {
    const uids = Array.from(selected);
    if (uids.length === 0) return;
    action.mutate({ folder, uids, action: act, targetFolder });
    const removesRows = act !== 'markSeen' && act !== 'markUnseen';
    if (selectedUid !== null && selected.has(selectedUid) && removesRows) {
      setSelectedUid(null);
    }
    clearSelection();
  };

  // Mark the selection read — unless every selected message we can see is
  // already read, in which case mark them unread (toggle behavior).
  const bulkToggleRead = () => {
    const visible = messages.filter((m) => selected.has(m.uid));
    const allRead = visible.length > 0 && visible.every((m) => m.seen);
    runBulk(allRead ? 'markUnseen' : 'markSeen');
  };

  const bulkMove = (targetFolder: string) => runBulk('move', targetFolder);
  const bulkDelete = () => confirmDelete(selected.size, () => runBulk('delete'));
  const bulkMarkSpam = () => runBulk('markSpam');
  const bulkNotSpam = () => runBulk('notSpam');

  const currentFolderRole: FolderRole | undefined = (folders.data ?? []).find(
    (f) => f.path === folder,
  )?.role;

  // Folders a bulk move can target: any selectable folder other than the
  // current one (you can't move messages into the folder they're already in).
  const moveTargets: MailFolder[] = (folders.data ?? []).filter(
    (f) => f.selectable && f.path !== folder,
  );

  return {
    // folders
    folders,
    folder,
    selectFolder,
    currentFolderRole,
    moveTargets,

    // listing
    messages,
    total,
    listLoading: active.isLoading || active.isFetching,

    // reading
    selectedUid,
    setSelectedUid,
    message,
    openMessageWindow,

    // search
    searchInput,
    setSearchInput,
    submitSearch,
    search,

    // filter / sort
    filter,
    selectFilter,
    sort,
    selectSort,

    // paging
    page,
    setPage,
    pageSize,

    // compose
    compose,
    openCompose,
    openNewCompose,
    closeCompose,
    openReply,
    openForward,

    // single-message actions
    onRowAction,
    onDelete,
    onMarkSpam,
    onNotSpam,

    // selection
    selected,
    selectedCount: selected.size,
    allMatching,
    pageAllSelected,
    pageSomeSelected,
    toggleOne,
    togglePage,
    selectAllMatching,
    clearSelection,

    // bulk
    action,
    bulkToggleRead,
    bulkMove,
    bulkDelete,
    bulkMarkSpam,
    bulkNotSpam,
  };
}

export type MailboxController = ReturnType<typeof useMailbox>;
