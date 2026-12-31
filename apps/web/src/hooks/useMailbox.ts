import type {
  FolderRole,
  MailFolder,
  MessageDetail,
  MessageListFilter,
  MessageListSort,
} from '@jmail/shared';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import * as mailApi from '../api/mail';
import type { RowAction } from '../components/MessageList';
import {
  EMPTY_DRAFT,
  forwardDraft,
  newDraft,
  replyDraft,
  type ComposeDraft,
} from '../utils/compose';
import { rowFor, rowUids } from '../utils/conversations';
import { draftFromMessage } from '../utils/composeDom';
import { messageCount, type MessageDrag } from '../utils/messageDrag';
import { openMessagePopup } from '../utils/windows';
import { useFolders, useMessageAction, useMessages, useOpenMessage, useSearch } from './useMail';
import { usePrefs, usePrefsLoaded } from './usePrefs';
import { useSession } from './useSession';

/**
 * Centralizes all mailbox state and actions (folder/search/filter/sort/paging,
 * reading, compose, single-message + bulk actions, and multi-select). Shared by
 * the desktop and mobile mailbox shells so both behave identically.
 */
export function useMailbox() {
  const prefs = usePrefs();
  const selfEmail = useSession().user?.email ?? '';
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
  const folders = useFolders();
  const currentFolderRole: FolderRole | undefined = (folders.data ?? []).find(
    (f) => f.path === folder,
  )?.role;
  // Drafts are opened one by one for editing, and only date order keeps a
  // conversation's place in the list meaningful.
  const threads =
    prefs.mailbox.conversations &&
    currentFolderRole !== 'drafts' &&
    (sort === 'dateDesc' || sort === 'dateAsc');
  const browse = useMessages(folder, page, pageSize, filter, sort, threads);
  const searching = useSearch(folder, search, page, pageSize, filter, sort, threads);
  const active = search.trim() ? searching : browse;
  const messages = useMemo(() => active.data?.messages ?? [], [active.data?.messages]);
  const total = active.data?.total ?? 0;
  const grouped = active.data?.grouped ?? false;

  // Rows with several messages open as a conversation, others as before. The
  // open row can leave the page (new mail, an "Unread" filter): keep the view.
  const openRow = rowFor(messages, selectedUid);
  const openCount = openRow ? (openRow.thread?.count ?? 1) : null;
  const [wasConversation, setWasConversation] = useState(false);
  useEffect(() => {
    if (openCount !== null) setWasConversation(openCount > 1);
  }, [openCount]);
  const isConversation =
    selectedUid !== null && threads && (openCount !== null ? openCount > 1 : wasConversation);

  const message = useOpenMessage(folder, isConversation ? null : selectedUid);
  const action = useMessageAction();

  // Apply the saved default sort once the stored prefs arrive.
  const appliedDefaultSort = useRef(false);
  useEffect(() => {
    if (!prefsLoaded || appliedDefaultSort.current) return;
    appliedDefaultSort.current = true;
    setSort(prefs.mailbox.defaultSort);
  }, [prefsLoaded, prefs.mailbox.defaultSort]);

  // Apply a ?compose=<addr> query param (e.g. mailto links) once.
  useEffect(() => {
    const recipient = params.get('compose');
    if (!recipient) return;
    setCompose({
      opened: true,
      draft: newDraft(prefs.compose, [recipient]),
    });
    setParams({}, { replace: true });
  }, [params, setParams, prefs.compose]);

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
  }, [folder, filter, sort, search, threads, grouped, clearSelection]);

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
  /** Shows the compose window again with what it already holds (undo send). */
  const reopenCompose = () => setCompose((c) => ({ ...c, opened: true }));
  const openNewCompose = () => openCompose(newDraft(prefs.compose));
  const openReply = (m: MessageDetail) => openCompose(replyDraft(m, prefs, selfEmail, false));
  const openReplyAll = (m: MessageDetail) => openCompose(replyDraft(m, prefs, selfEmail, true));
  const openForward = (m: MessageDetail) => openCompose(forwardDraft(m, prefs));
  const openDraft = (m: MessageDetail) => openCompose(draftFromMessage(m, prefs));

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
    const row = rowFor(messages, uid);
    // Deleting and unflagging cover the whole conversation; flagging and
    // marking unread apply to its newest message.
    const uids = row && (act === 'delete' || act === 'unflag') ? rowUids(row) : [uid];
    const run = () => {
      action.mutate({ folder, uids, action: act });
      if (act === 'delete' && selectedUid !== null && uids.includes(selectedUid)) {
        setSelectedUid(null);
      }
    };
    if (act === 'delete') confirmDelete(uids.length, run);
    else run();
  };

  /** Closes the reader once `uids` leave the folder, or moves to what is left of the conversation. */
  const leaveMessages = (from: string, uids: number[]) => {
    if (from !== folder || selectedUid === null || !uids.includes(selectedUid)) return;
    const rest = openRow ? rowUids(openRow).filter((uid) => !uids.includes(uid)) : [];
    setSelectedUid(rest[rest.length - 1] ?? null);
  };

  const removeMessages = (from: string, uids: number[], act: 'delete' | 'markSpam' | 'notSpam') => {
    const run = () => {
      action.mutate({ folder: from, uids, action: act });
      leaveMessages(from, uids);
    };
    if (act === 'delete') confirmDelete(uids.length, run);
    else run();
  };

  const onDelete = (m: MessageDetail) => removeMessages(m.folder, [m.uid], 'delete');
  const onMarkSpam = (m: MessageDetail) => removeMessages(m.folder, [m.uid], 'markSpam');
  const onNotSpam = (m: MessageDetail) => removeMessages(m.folder, [m.uid], 'notSpam');

  // ── Selection helpers ─────────────────────────────────────────────────────
  const pageUids = useMemo(() => messages.flatMap(rowUids), [messages]);
  const pageAllSelected = pageUids.length > 0 && pageUids.every((u) => selected.has(u));
  const pageSomeSelected = pageUids.some((u) => selected.has(u));

  /** Selects or deselects a row, with every message of its conversation. */
  const toggleOne = (uid: number) => {
    const row = rowFor(messages, uid);
    const uids = row ? rowUids(row) : [uid];
    setAllMatching(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (uids.some((u) => next.has(u))) uids.forEach((u) => next.delete(u));
      else uids.forEach((u) => next.add(u));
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
    const { uids } = await mailApi.getMessageUids(folder, filter, search.trim(), grouped);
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
    const visible = messages.filter((m) => rowUids(m).some((u) => selected.has(u)));
    const allRead = visible.length > 0 && visible.every((m) => m.seen);
    runBulk(allRead ? 'markUnseen' : 'markSeen');
  };

  const bulkMove = (targetFolder: string) => runBulk('move', targetFolder);
  const bulkDelete = () => confirmDelete(selected.size, () => runBulk('delete'));
  const bulkMarkSpam = () => runBulk('markSpam');
  const bulkNotSpam = () => runBulk('notSpam');

  // ── Dragging messages onto a folder ───────────────────────────────────────
  const [drag, setDrag] = useState<MessageDrag | null>(null);
  const startDrag = (uids: number[]) => setDrag({ folder, uids });
  const endDrag = () => setDrag(null);
  const dropMessages = (targetFolder: string) => {
    setDrag(null);
    // Null when the drag started in another window.
    if (!drag || drag.folder === targetFolder) return;
    const { folder: from, uids } = drag;
    const name = (folders.data ?? []).find((f) => f.path === targetFolder)?.name ?? targetFolder;
    action.mutateAsync({ folder: from, uids, action: 'move', targetFolder }).then(
      () => notifications.show({ message: `Moved ${messageCount(uids.length)} to ${name}.` }),
      () =>
        notifications.show({
          color: 'red',
          message: `Could not move ${messageCount(uids.length)} to ${name}.`,
        }),
    );
    leaveMessages(from, uids);
    if (uids.some((uid) => selected.has(uid))) clearSelection();
  };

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
    grouped,
    listLoading: active.isLoading || active.isFetching,

    // reading
    selectedUid,
    setSelectedUid,
    message,
    isConversation,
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
    reopenCompose,
    openReply,
    openReplyAll,
    openForward,
    openDraft,
    isDraftsFolder: currentFolderRole === 'drafts',

    // single-message actions
    onRowAction,
    onDelete,
    onMarkSpam,
    onNotSpam,
    removeMessages,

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

    // drag to a folder
    drag,
    startDrag,
    endDrag,
    dropMessages,
  };
}

export type MailboxController = ReturnType<typeof useMailbox>;
