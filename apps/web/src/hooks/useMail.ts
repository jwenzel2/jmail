import type {
  Conversation,
  MailFolder,
  MessageAction,
  MessageDetail,
  MessageListFilter,
  MessageListResponse,
  MessageListSort,
  SpamReportResult,
} from '@jmail/shared';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import * as mail from '../api/mail';
import {
  markConversationSeen,
  removeFromConversation,
  removeFromList,
} from '../utils/conversations';
import { usePrefs } from './usePrefs';

/**
 * Opens a Server-Sent Events connection (one per app instance, mounted in the
 * layout so it runs on every page), invalidates message/folder caches when
 * the Inbox changes, and calls `onNewMail` when messages arrived.
 */
export function useMailEvents(onNewMail?: (count: number) => void) {
  const qc = useQueryClient();
  // Read the latest callback without reopening the stream when it changes.
  const onNewMailRef = useRef(onNewMail);
  useEffect(() => {
    onNewMailRef.current = onNewMail;
  }, [onNewMail]);

  useEffect(() => {
    const es = new EventSource('/api/mail/events', { withCredentials: true });
    es.addEventListener('message', (event: MessageEvent<string>) => {
      try {
        const data = JSON.parse(event.data) as {
          type: string;
          folder?: string;
          newCount?: number;
        };
        if (data.type === 'mail') {
          void qc.invalidateQueries({ queryKey: ['messages', data.folder ?? 'INBOX'] });
          void qc.invalidateQueries({ queryKey: ['conversation'] });
          void qc.invalidateQueries({ queryKey: ['folders'] });
          if (typeof data.newCount === 'number' && data.newCount > 0) {
            onNewMailRef.current?.(data.newCount);
          }
        }
      } catch {
        /* ignore malformed events */
      }
    });
    return () => es.close();
  }, [qc]);
}

export function useFolders() {
  return useQuery({
    queryKey: ['folders'],
    queryFn: mail.getFolders,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
}

export function useMessages(
  folder: string,
  page: number,
  pageSize: number,
  filter: MessageListFilter,
  sort: MessageListSort,
  threads: boolean,
) {
  return useQuery({
    queryKey: ['messages', folder, page, pageSize, filter, sort, threads],
    queryFn: () => mail.getMessages(folder, page, pageSize, filter, sort, threads),
    placeholderData: (prev) => prev,
    // IMAP IDLE/SSE is the fast path. Polling is the recovery path for proxies
    // or mail servers that drop/disable long-lived IDLE connections.
    // A large folder is first listed ungrouped while the server reads it; ask
    // again soon for its conversations.
    refetchInterval: ({ state }) =>
      threads && state.data && !state.data.grouped ? 2_000 : 30_000,
    refetchOnWindowFocus: true,
  });
}

export function useSearch(
  folder: string,
  query: string,
  page: number,
  pageSize: number,
  filter: MessageListFilter,
  sort: MessageListSort,
  threads: boolean,
) {
  return useQuery({
    queryKey: ['search', folder, query, page, pageSize, filter, sort, threads],
    queryFn: () => mail.searchMessages(folder, query, page, pageSize, filter, sort, threads),
    enabled: query.trim().length > 0,
    placeholderData: (prev) => prev,
  });
}

export function useMessage(folder: string | null, uid: number | null, peek = false) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ['message', folder, uid],
    queryFn: () => mail.getMessage(folder as string, uid as number, peek),
    enabled: folder !== null && uid !== null,
  });

  useEffect(() => {
    if (query.data && folder) {
      // Opening a message marks it read; without this, a conversation opened
      // again from the cache would treat it as unread.
      const { uid: openUid, seen } = query.data;
      if (seen) {
        qc.setQueriesData<Conversation>(
          { queryKey: ['conversation'] },
          (view) => view && markConversationSeen(view, folder, openUid),
        );
      }
      void qc.invalidateQueries({ queryKey: ['messages', folder] });
      void qc.invalidateQueries({ queryKey: ['search', folder] });
      void qc.invalidateQueries({ queryKey: ['folders'] });
    }
  }, [query.data, folder, qc]);

  return query;
}

/**
 * A message being read. Marks it read per the mark-as-read preference: on
 * fetch, after a delay while it stays open, or never.
 */
export function useOpenMessage(folder: string | null, uid: number | null) {
  const qc = useQueryClient();
  const delay = usePrefs().reading.markReadDelaySec;
  // With a delay (or "never"), fetch without setting \Seen; the timer does it.
  const query = useMessage(folder, uid, delay !== 0);
  const { mutate } = useMessageAction();
  const shown = query.data;
  useEffect(() => {
    if (!shown || shown.seen || delay <= 0) return;
    const timer = window.setTimeout(() => {
      mutate({ folder: shown.folder, uids: [shown.uid], action: 'markSeen' });
      qc.setQueryData<MessageDetail>(['message', shown.folder, shown.uid], (m) =>
        m ? { ...m, seen: true } : m,
      );
    }, delay * 1000);
    return () => window.clearTimeout(timer);
  }, [shown, delay, mutate, qc]);
  return query;
}

export function useConversation(folder: string, uid: number) {
  return useQuery({
    queryKey: ['conversation', folder, uid],
    queryFn: () => mail.getConversation(folder, uid),
  });
}

function notifySpamReport(action: MessageAction, result: SpamReportResult) {
  const asSpam = action.action === 'markSpam';
  const moved = asSpam ? 'Moved to Junk' : 'Moved to Inbox';
  if (!result.rspamdConfigured) {
    notifications.show({
      color: 'yellow',
      message: `${moved}. Rspamd is not configured, so the filter was not trained.`,
    });
  } else if (result.failed > 0) {
    notifications.show({
      color: 'red',
      title: `${moved}, but Rspamd learning failed`,
      message: `${result.failed} of ${result.failed + result.learned} message(s) could not be learned as ${asSpam ? 'spam' : 'ham'}.`,
    });
  } else {
    notifications.show({
      color: 'green',
      message: `${moved} and reported to Rspamd as ${asSpam ? 'spam' : 'not spam'}.`,
    });
  }
}

export function useMessageAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: MessageAction) => mail.applyAction(action),
    onMutate: async (action) => {
      // MOVE/DELETE can take a while to finish on the IMAP server. Remove the
      // affected rows before awaiting that request so the mailbox responds as
      // soon as the user clicks. Keep snapshots so a failed operation can be
      // rolled back without losing the current view.
      if (
        action.action === 'delete' ||
        action.action === 'move' ||
        action.action === 'markSpam' ||
        action.action === 'notSpam'
      ) {
        await Promise.all([
          qc.cancelQueries({ queryKey: ['messages', action.folder] }),
          qc.cancelQueries({ queryKey: ['search', action.folder] }),
          qc.cancelQueries({ queryKey: ['conversation'] }),
        ]);

        const messageViews = qc.getQueriesData<MessageListResponse>({
          queryKey: ['messages', action.folder],
        });
        const searchViews = qc.getQueriesData<MessageListResponse>({
          queryKey: ['search', action.folder],
        });
        const conversationViews = qc.getQueriesData<Conversation>({ queryKey: ['conversation'] });
        const removed = new Set(action.uids);
        const removeFromView = (view: MessageListResponse | undefined) =>
          view && removeFromList(view, removed);

        qc.setQueriesData<MessageListResponse>(
          { queryKey: ['messages', action.folder] },
          removeFromView,
        );
        qc.setQueriesData<MessageListResponse>(
          { queryKey: ['search', action.folder] },
          removeFromView,
        );

        qc.setQueriesData<Conversation>(
          { queryKey: ['conversation'] },
          (view) => view && removeFromConversation(view, action.folder, removed),
        );

        return { messageViews, searchViews, conversationViews };
      }

      return undefined;
    },
    onError: (_error, _action, context) => {
      context?.messageViews.forEach(([queryKey, data]) => qc.setQueryData(queryKey, data));
      context?.searchViews.forEach(([queryKey, data]) => qc.setQueryData(queryKey, data));
      context?.conversationViews.forEach(([queryKey, data]) => qc.setQueryData(queryKey, data));
    },
    onSuccess: (result, action) => {
      if ('rspamdConfigured' in result) {
        notifySpamReport(action, result);
        // The Junk / Inbox destination isn't named in the action; mark every
        // cached listing stale so it refetches when next viewed.
        void qc.invalidateQueries({ queryKey: ['messages'], refetchType: 'none' });
      }
      // MOVE/DELETE updates the API's source-folder cache in place. Refetch only
      // active source views; inactive pages can remain cached until revisited.
      void qc.invalidateQueries({
        queryKey: ['messages', action.folder],
        refetchType: 'active',
      });
      if (action.targetFolder) {
        void qc.invalidateQueries({
          queryKey: ['messages', action.targetFolder],
          refetchType: 'none',
        });
      }
      void qc.invalidateQueries({ queryKey: ['search', action.folder], refetchType: 'active' });
      void qc.invalidateQueries({ queryKey: ['conversation'] });
      void qc.invalidateQueries({ queryKey: ['folders'] });
    },
  });
}

export function useSendMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: mail.sendMessage,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['messages'] });
      void qc.invalidateQueries({ queryKey: ['conversation'] });
      void qc.invalidateQueries({ queryKey: ['folders'] });
    },
  });
}

export type { MailFolder, MessageListResponse };
