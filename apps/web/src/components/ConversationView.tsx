import type { ConversationMessage } from '@jmail/shared';
import {
  ActionIcon,
  Badge,
  Box,
  Center,
  Group,
  Loader,
  Paper,
  ScrollArea,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { IconMailCheck, IconShieldX, IconStarFilled, IconTrash } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useDateFormat } from '../hooks/useDateFormat';
import { useConversation, useOpenMessage } from '../hooks/useMail';
import type { MailboxController } from '../hooks/useMailbox';
import { formatAddressList } from '../utils/format';
import { MessageView } from './MessageView';

const keyOf = (m: ConversationMessage) => `${m.folder}:${m.uid}`;

function CollapsedMessage({
  message,
  folderName,
  onExpand,
}: {
  message: ConversationMessage;
  /** Set when the message is in another folder than the one listed. */
  folderName: string | null;
  onExpand: () => void;
}) {
  const formatDate = useDateFormat();
  return (
    <UnstyledButton aria-expanded={false} w="100%" px="sm" py="xs" onClick={onExpand}>
      <Group justify="space-between" wrap="nowrap" gap="xs">
        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
          <Text size="sm" fw={message.seen ? 500 : 700} truncate>
            {formatAddressList(message.from) || '(unknown sender)'}
          </Text>
          {folderName ? (
            <Badge size="xs" variant="light" color="gray" style={{ flex: 'none' }}>
              {folderName}
            </Badge>
          ) : null}
        </Group>
        <Group gap={4} wrap="nowrap" style={{ flex: 'none' }}>
          {message.flagged ? (
            <IconStarFilled size={12} color="var(--mantine-color-yellow-6)" />
          ) : null}
          <Text size="xs" c="dimmed">
            {formatDate.list(message.date)}
          </Text>
        </Group>
      </Group>
    </UnstyledButton>
  );
}

function ExpandedMessage({
  message,
  mb,
  onCollapse,
}: {
  message: ConversationMessage;
  mb: MailboxController;
  onCollapse: () => void;
}) {
  const detail = useOpenMessage(message.folder, message.uid);
  if (!detail.data) {
    return (
      <Center py="lg">
        {detail.isLoading ? (
          <Loader size="sm" />
        ) : (
          <Text size="sm" c="dimmed">
            Message unavailable
          </Text>
        )}
      </Center>
    );
  }
  return (
    <MessageView
      message={detail.data}
      embedded
      onCollapse={onCollapse}
      isJunk={mb.currentFolderRole === 'junk'}
      onReply={mb.openReply}
      onReplyAll={mb.openReplyAll}
      onForward={mb.openForward}
      onDelete={mb.onDelete}
      onMarkSpam={mb.onMarkSpam}
      onNotSpam={mb.onNotSpam}
    />
  );
}

/**
 * The conversation around message `uid` of the listed folder, oldest message
 * first. Unread messages and the newest one start expanded; expanding a message
 * is what loads it and marks it read.
 */
export function ConversationView({ mb, uid }: { mb: MailboxController; uid: number }) {
  const { data, isLoading } = useConversation(mb.folder, uid);
  // Whether each message is expanded, decided when it first appears so that
  // marking it read doesn't fold it again.
  const [expanded, setExpanded] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const messages = data?.messages;
  useEffect(() => {
    if (!messages) return;
    setExpanded((prev) => {
      const added = messages.filter((m) => !prev.has(keyOf(m)));
      if (added.length === 0) return prev;
      const last = messages[messages.length - 1];
      return new Map([...prev, ...added.map((m) => [keyOf(m), !m.seen || m === last] as const)]);
    });
  }, [messages]);

  // Start at the first expanded message, past the ones already read.
  const startRef = useRef<HTMLDivElement>(null);
  const start = messages?.find((m) => expanded.get(keyOf(m)));
  const scrolled = useRef(false);
  useEffect(() => {
    if (scrolled.current || !startRef.current) return;
    scrolled.current = true;
    startRef.current.scrollIntoView({ block: 'start' });
  }, [start]);

  if (!messages || messages.length === 0) {
    return (
      <Center h="100%">
        {isLoading ? <Loader /> : <Text c="dimmed">Conversation unavailable</Text>}
      </Center>
    );
  }

  const toggle = (key: string, open: boolean) =>
    setExpanded((prev) => new Map(prev).set(key, open));
  // Actions on the conversation cover its messages in this folder only, so
  // deleting it from the Inbox keeps your replies in Sent.
  const own = messages.filter((m) => m.folder === mb.folder).map((m) => m.uid);
  const folderName = (path: string) =>
    path === mb.folder ? null : (mb.folders.data?.find((f) => f.path === path)?.name ?? path);

  return (
    <Stack gap={0} h="100%">
      <Group
        justify="space-between"
        align="flex-start"
        wrap="nowrap"
        p="md"
        style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
      >
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Title order={4}>{messages[0]?.subject || '(no subject)'}</Title>
          <Text size="xs" c="dimmed">
            {messages.length} message{messages.length === 1 ? '' : 's'}
          </Text>
        </Box>
        {own.length > 0 ? (
          <Group gap={4} wrap="nowrap">
            {mb.currentFolderRole === 'junk' ? (
              <Tooltip label="Conversation is not spam">
                <ActionIcon
                  variant="subtle"
                  color="green"
                  aria-label="Conversation is not spam"
                  onClick={() => mb.removeMessages(mb.folder, own, 'notSpam')}
                >
                  <IconMailCheck size={18} />
                </ActionIcon>
              </Tooltip>
            ) : (
              <Tooltip label="Report conversation as spam">
                <ActionIcon
                  variant="subtle"
                  color="orange"
                  aria-label="Report conversation as spam"
                  onClick={() => mb.removeMessages(mb.folder, own, 'markSpam')}
                >
                  <IconShieldX size={18} />
                </ActionIcon>
              </Tooltip>
            )}
            <Tooltip label="Delete conversation">
              <ActionIcon
                variant="subtle"
                color="red"
                aria-label="Delete conversation"
                onClick={() => mb.removeMessages(mb.folder, own, 'delete')}
              >
                <IconTrash size={18} />
              </ActionIcon>
            </Tooltip>
          </Group>
        ) : null}
      </Group>
      <ScrollArea style={{ flex: 1, minHeight: 0 }} type="auto">
        <Stack gap="xs" p="xs">
          {messages.map((m) => {
            const key = keyOf(m);
            return (
              <Paper key={key} withBorder ref={m === start ? startRef : undefined}>
                {expanded.get(key) ? (
                  <ExpandedMessage message={m} mb={mb} onCollapse={() => toggle(key, false)} />
                ) : (
                  <CollapsedMessage
                    message={m}
                    folderName={folderName(m.folder)}
                    onExpand={() => toggle(key, true)}
                  />
                )}
              </Paper>
            );
          })}
        </Stack>
      </ScrollArea>
    </Stack>
  );
}
