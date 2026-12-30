import type {
  Conversation,
  MailFolder,
  MessageAction,
  MessageDetail,
  MessageListFilter,
  MessageListResponse,
  MessageListSort,
  SaveDraft,
  SaveDraftResponse,
  SendMessage,
  SpamReportResult,
} from '@jmail/shared';
import { apiGet, apiSend } from './client';

const enc = encodeURIComponent;

export const getFolders = () => apiGet<MailFolder[]>('/api/mail/folders');

export const getMessages = (
  folder: string,
  page: number,
  pageSize: number,
  filter: MessageListFilter,
  sort: MessageListSort,
  threads: boolean,
) =>
  apiGet<MessageListResponse>(
    `/api/mail/messages?folder=${enc(folder)}&page=${page}&pageSize=${pageSize}&filter=${filter}&sort=${sort}${threads ? '&threads=1' : ''}`,
  );

/** All messages of the conversation that the given message belongs to. */
export const getConversation = (folder: string, uid: number) =>
  apiGet<Conversation>(`/api/mail/conversation?folder=${enc(folder)}&uid=${uid}`);

/** `peek` fetches without marking the message read (for a mark-as-read delay). */
export const getMessage = (folder: string, uid: number, peek = false) =>
  apiGet<MessageDetail>(`/api/mail/message/${enc(folder)}/${uid}${peek ? '?peek=1' : ''}`);

export const emptyFolder = (role: 'trash' | 'junk') =>
  apiSend<{ ok: boolean; removed: number }>('POST', '/api/mail/folders/empty', { role });

export const searchMessages = (
  folder: string,
  q: string,
  page: number,
  pageSize: number,
  filter: MessageListFilter,
  sort: MessageListSort,
  threads: boolean,
) =>
  apiGet<MessageListResponse>(
    `/api/mail/search?folder=${enc(folder)}&q=${enc(q)}&page=${page}&pageSize=${pageSize}&filter=${filter}&sort=${sort}${threads ? '&threads=1' : ''}`,
  );

/** All UIDs matching the current folder + filter (+ search), for "select all". */
export const getMessageUids = (
  folder: string,
  filter: MessageListFilter,
  q: string,
  threads: boolean,
) =>
  apiGet<{ uids: number[] }>(
    `/api/mail/message-uids?folder=${enc(folder)}&filter=${filter}${q ? `&q=${enc(q)}` : ''}${threads ? '&threads=1' : ''}`,
  );

export const applyAction = (action: MessageAction) =>
  apiSend<{ ok: true } | SpamReportResult>('POST', '/api/mail/actions', action);

export const sendMessage = (msg: SendMessage) =>
  apiSend<{ messageId?: string }>('POST', '/api/mail/send', msg);

export const saveDraft = (draft: SaveDraft) =>
  apiSend<SaveDraftResponse>('POST', '/api/mail/drafts', draft);

export const deleteDraft = (uid: number) =>
  apiSend<{ ok: true }>('DELETE', `/api/mail/drafts/${uid}`);

export const attachmentUrl = (folder: string, uid: number, partId: string) =>
  `/api/mail/message/${enc(folder)}/${uid}/attachment/${enc(partId)}`;

export const messageSourceUrl = (folder: string, uid: number) =>
  `/api/mail/message/${enc(folder)}/${uid}/source.eml`;

export const messageWindowUrl = (folder: string, uid: number) => `/message/${enc(folder)}/${uid}`;
