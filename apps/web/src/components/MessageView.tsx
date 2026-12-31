import type { MessageDetail } from '@jmail/shared';
import {
  ActionIcon,
  Alert,
  Anchor,
  Box,
  Button,
  Code,
  Divider,
  Group,
  Menu,
  Modal,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconArrowBackUp,
  IconArrowBackUpDouble,
  IconArrowForwardUp,
  IconDownload,
  IconExternalLink,
  IconMailCheck,
  IconMenu2,
  IconPaperclip,
  IconPencil,
  IconPhoto,
  IconShieldX,
  IconSourceCode,
  IconTrash,
} from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { attachmentUrl, messageSourceUrl, messageWindowUrl } from '../api/mail';
import { useDateFormat } from '../hooks/useDateFormat';
import { usePrefs } from '../hooks/usePrefs';
import { formatAddressFull, formatBytes } from '../utils/format';
import { downloadAttachment } from '../utils/download';
import { hasRemoteContent } from '../utils/remoteContent';
import { openMessagePopup } from '../utils/windows';
import { MessageFrame } from './MessageFrame';
import { EncryptedPlaceholder, PgpBanner } from './pgp/PgpBanner';
import { usePgpMessage } from './pgp/usePgpMessage';

export function MessageView({
  message: received,
  isJunk,
  onReply,
  onReplyAll,
  onForward,
  onEditDraft,
  onDelete,
  onMarkSpam,
  onNotSpam,
  standalone = false,
  embedded = false,
  onCollapse,
}: {
  message: MessageDetail;
  isJunk: boolean;
  onReply: (m: MessageDetail) => void;
  onReplyAll?: (m: MessageDetail) => void;
  onForward: (m: MessageDetail) => void;
  /** Set in the Drafts folder: continue editing the draft. */
  onEditDraft?: (m: MessageDetail) => void;
  onDelete: (m: MessageDetail) => void;
  onMarkSpam: (m: MessageDetail) => void;
  onNotSpam: (m: MessageDetail) => void;
  standalone?: boolean;
  /** Part of a conversation: as tall as its content, without the subject line. */
  embedded?: boolean;
  /** Embedded only: clicking the sender line folds the message. */
  onCollapse?: () => void;
}) {
  const formatDate = useDateFormat();
  const pgp = usePgpMessage(received, isJunk);
  // From here on, a decrypted or verified message stands in for the received one.
  const message = pgp.view;
  // Loading images from a decrypted message can reveal its content to whoever
  // tampered with it, so those always wait for a click.
  const alwaysLoadImages = usePrefs().reading.remoteImages === 'always' && pgp.kind !== 'encrypted';
  const [showImages, setShowImages] = useState(alwaysLoadImages);
  const [showHeaders, setShowHeaders] = useState(false);
  // "Load images" applies to one message only. Callers key this component by
  // message, but reset here too so a reused instance never carries it over.
  useEffect(() => {
    setShowImages(alwaysLoadImages);
  }, [message.folder, message.uid, alwaysLoadImages]);
  const hasRemote = useMemo(() => hasRemoteContent(message.html), [message.html]);
  const visibleAttachments = message.attachments.filter((a) => !a.inline || a.filename);
  const openedAttachments = message.opened?.attachments ?? [];
  const waiting = pgp.kind === 'encrypted' && !message.opened;

  const sender = (
    <Group gap="xs" mt={embedded ? 0 : 6}>
      <Text size="sm" fw={600}>
        {message.from.map(formatAddressFull).join(', ')}
      </Text>
      <Text size="xs" c="dimmed">
        {formatDate.full(message.date)}
      </Text>
    </Group>
  );

  return (
    <Stack gap={0} h={embedded ? undefined : '100%'}>
      <Box p={embedded ? 'sm' : 'md'}>
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          {embedded ? (
            <UnstyledButton
              aria-expanded
              aria-label="Collapse message"
              onClick={onCollapse}
              style={{ flex: 1, minWidth: 0 }}
            >
              {sender}
            </UnstyledButton>
          ) : (
            <Title order={4} style={{ flex: 1 }}>
              {message.subject || '(no subject)'}
            </Title>
          )}
          <Group gap={4} wrap="nowrap">
            {!standalone && onEditDraft ? (
              <Button
                size="xs"
                leftSection={<IconPencil size={14} />}
                // Editing it before decrypting would replace it with an empty draft.
                disabled={waiting}
                onClick={() => onEditDraft(message)}
              >
                Edit draft
              </Button>
            ) : null}
            {!standalone ? (
              <>
                <Tooltip label="Reply">
                  <ActionIcon variant="subtle" onClick={() => onReply(message)}>
                    <IconArrowBackUp size={18} />
                  </ActionIcon>
                </Tooltip>
                {onReplyAll && message.to.length + message.cc.length > 1 ? (
                  <Tooltip label="Reply all">
                    <ActionIcon variant="subtle" onClick={() => onReplyAll(message)}>
                      <IconArrowBackUpDouble size={18} />
                    </ActionIcon>
                  </Tooltip>
                ) : null}
                <Tooltip label="Forward">
                  <ActionIcon variant="subtle" onClick={() => onForward(message)}>
                    <IconArrowForwardUp size={18} />
                  </ActionIcon>
                </Tooltip>
              </>
            ) : null}
            <Menu position="bottom-end" withArrow>
              <Menu.Target>
                <Tooltip label="More">
                  <ActionIcon variant="subtle">
                    <IconMenu2 size={18} />
                  </ActionIcon>
                </Tooltip>
              </Menu.Target>
              <Menu.Dropdown>
                {!standalone ? (
                  <Menu.Item
                    leftSection={<IconExternalLink size={16} />}
                    onClick={() => openMessagePopup(messageWindowUrl(message.folder, message.uid))}
                  >
                    Open in new window
                  </Menu.Item>
                ) : null}
                <Menu.Item
                  leftSection={<IconSourceCode size={16} />}
                  onClick={() => setShowHeaders(true)}
                >
                  View message headers
                </Menu.Item>
                <Menu.Item
                  component="a"
                  href={messageSourceUrl(message.folder, message.uid)}
                  download
                  leftSection={<IconDownload size={16} />}
                >
                  Download message (.eml)
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
            {!standalone && isJunk ? (
              <Tooltip label="Not spam (move to Inbox and train Rspamd)">
                <ActionIcon variant="subtle" color="green" onClick={() => onNotSpam(message)}>
                  <IconMailCheck size={18} />
                </ActionIcon>
              </Tooltip>
            ) : !standalone ? (
              <Tooltip label="Report spam (move to Junk and train Rspamd)">
                <ActionIcon variant="subtle" color="orange" onClick={() => onMarkSpam(message)}>
                  <IconShieldX size={18} />
                </ActionIcon>
              </Tooltip>
            ) : null}
            {!standalone ? (
              <Tooltip label="Delete">
                <ActionIcon variant="subtle" color="red" onClick={() => onDelete(message)}>
                  <IconTrash size={18} />
                </ActionIcon>
              </Tooltip>
            ) : null}
          </Group>
        </Group>
        {embedded ? null : sender}
        <Text size="xs" c="dimmed">
          To: {message.to.map(formatAddressFull).join(', ') || '(undisclosed)'}
        </Text>
      </Box>

      <Divider />

      <PgpBanner message={received} pgp={pgp} />

      {isJunk && message.html ? (
        <Text size="xs" c="dimmed" px="md" py={6}>
          This message is in Junk, so its links are turned off.
        </Text>
      ) : null}

      {hasRemote && !showImages ? (
        <Alert
          color="yellow"
          radius={0}
          icon={<IconPhoto size={18} />}
          title="Remote images blocked"
        >
          <Group justify="space-between">
            <Text size="sm">This message contains remote images, which can track you.</Text>
            <Button size="xs" variant="light" onClick={() => setShowImages(true)}>
              Load images
            </Button>
          </Group>
        </Alert>
      ) : null}

      <Box style={embedded ? undefined : { flex: 1, minHeight: 0 }}>
        {waiting ? (
          <EncryptedPlaceholder pgp={pgp} />
        ) : message.html ? (
          <MessageFrame html={message.html} allowImages={showImages} fitContent={embedded} />
        ) : (
          <Box component="pre" p="md" style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>
            {message.text ?? '(empty message)'}
          </Box>
        )}
      </Box>

      {visibleAttachments.length + openedAttachments.length > 0 ? (
        <>
          <Divider />
          <Group p="sm" gap="sm">
            {visibleAttachments.map((a) => (
              <Anchor
                key={a.partId}
                href={attachmentUrl(message.folder, message.uid, a.partId)}
                download={a.filename ?? undefined}
                size="sm"
              >
                <Group gap={4} wrap="nowrap">
                  <IconPaperclip size={14} />
                  {a.filename ?? 'attachment'}
                  <Text span c="dimmed" size="xs">
                    ({formatBytes(a.size)})
                  </Text>
                </Group>
              </Anchor>
            ))}
            {openedAttachments.map((a, i) => (
              <Anchor
                key={i}
                component="button"
                type="button"
                size="sm"
                onClick={() => downloadAttachment(a)}
              >
                <Group gap={4} wrap="nowrap">
                  <IconPaperclip size={14} />
                  {a.filename}
                  <Text span c="dimmed" size="xs">
                    ({formatBytes(a.size)})
                  </Text>
                </Group>
              </Anchor>
            ))}
          </Group>
        </>
      ) : null}

      <Modal
        opened={showHeaders}
        onClose={() => setShowHeaders(false)}
        title="Message headers"
        size="xl"
      >
        <Code block style={{ whiteSpace: 'pre-wrap', maxHeight: '70vh', overflow: 'auto' }}>
          {message.rawHeaders}
        </Code>
      </Modal>
    </Stack>
  );
}
