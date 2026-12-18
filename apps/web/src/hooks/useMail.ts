import type {
  MailFolder,
  MessageAction,
  MessageListFilter,
  MessageListResponse,
  MessageListSort,
  SpamReportResult,
} from '@jmail/shared';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import * as mail from '../api/mail';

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
) {
  return useQuery({
    queryKey: ['messages', folder, page, pageSize, filter, sort],
    queryFn: () => mail.getMessages(folder, page, pageSize, filter, sort),
    placeholderData: (prev) => prev,
    // IMAP IDLE/SSE is the fast path. Polling is the recovery path for proxies
    // or mail servers that drop/disable long-lived IDLE connections.
    refetchInterval: 30_000,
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
) {
  return useQuery({
    queryKey: ['search', folder, query, page, pageSize, filter, sort],
    queryFn: () => mail.searchMessages(folder, query, page, pageSize, filter, sort),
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
      void qc.invalidateQueries({ queryKey: ['messages', folder] });
      void qc.invalidateQueries({ queryKey: ['search', folder] });
      void qc.invalidateQueries({ queryKey: ['folders'] });
    }
  }, [query.data, folder, qc]);

  return query;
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
        ]);

        const messageViews = qc.getQueriesData<MessageListResponse>({
          queryKey: ['messages', action.folder],
        });
        const searchViews = qc.getQueriesData<MessageListResponse>({
          queryKey: ['search', action.folder],
        });
        const removed = new Set(action.uids);
        const removeFromView = (view: MessageListResponse | undefined) => {
          if (!view) return view;
          const messages = view.messages.filter((message) => !removed.has(message.uid));
          const removedFromPage = view.messages.length - messages.length;
          if (removedFromPage === 0) return view;
          return {
            ...view,
            messages,
            total: Math.max(0, view.total - removedFromPage),
          };
        };

        qc.setQueriesData<MessageListResponse>(
          { queryKey: ['messages', action.folder] },
          removeFromView,
        );
        qc.setQueriesData<MessageListResponse>(
          { queryKey: ['search', action.folder] },
          removeFromView,
        );

        return { messageViews, searchViews };
      }

      return undefined;
    },
    onError: (_error, _action, context) => {
      context?.messageViews.forEach(([queryKey, data]) => qc.setQueryData(queryKey, data));
      context?.searchViews.forEach(([queryKey, data]) => qc.setQueryData(queryKey, data));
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
      void qc.invalidateQueries({ queryKey: ['folders'] });
    },
  });
}

export type { MailFolder, MessageListResponse };
