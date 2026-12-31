import type { FolderRole, MailFolder } from '@jmail/shared';
import { Badge, Group, NavLink, ScrollArea, Stack, Text } from '@mantine/core';
import {
  IconArchive,
  IconFolder,
  IconInbox,
  IconNote,
  IconSend,
  IconStar,
  IconTrash,
  type Icon,
} from '@tabler/icons-react';
import { useState, type DragEvent } from 'react';
import { MESSAGE_DRAG_TYPE } from '../utils/messageDrag';

const ROLE_ICON: Partial<Record<FolderRole, Icon>> = {
  inbox: IconInbox,
  sent: IconSend,
  drafts: IconNote,
  trash: IconTrash,
  junk: IconArchive,
  archive: IconArchive,
  flagged: IconStar,
};

// Standard folders first (in this order), then everything else alphabetically.
const ROLE_ORDER: FolderRole[] = ['inbox', 'drafts', 'sent', 'junk', 'trash', 'archive'];

function sortFolders(folders: MailFolder[]): MailFolder[] {
  const rank = (f: MailFolder) => {
    const i = ROLE_ORDER.indexOf(f.role);
    return i === -1 ? ROLE_ORDER.length : i;
  };
  return [...folders]
    .filter((f) => f.selectable)
    .sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
}

export function FolderTree({
  folders,
  selected,
  onSelect,
  onDropMessages,
}: {
  folders: MailFolder[];
  selected: string | null;
  onSelect: (path: string) => void;
  /** Lets messages from the list be dropped on every folder but the open one. */
  onDropMessages?: (path: string) => void;
}) {
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const dropProps = (path: string) => {
    if (!onDropMessages || path === selected) return {};
    const accepts = (e: DragEvent) => e.dataTransfer.types.includes(MESSAGE_DRAG_TYPE);
    return {
      onDragOver: (e: DragEvent) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDropTarget(path);
      },
      onDragLeave: (e: DragEvent) => {
        // Also fires when moving onto the folder's own icon or label.
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDropTarget((current) => (current === path ? null : current));
      },
      onDrop: (e: DragEvent) => {
        if (!accepts(e)) return;
        e.preventDefault();
        setDropTarget(null);
        onDropMessages(path);
      },
    };
  };

  return (
    <ScrollArea h="100%">
      <Stack gap={2} p="xs">
        {sortFolders(folders).map((f) => {
          const Ico = ROLE_ICON[f.role] ?? IconFolder;
          return (
            <NavLink
              key={f.path}
              active={f.path === selected}
              onClick={() => onSelect(f.path)}
              {...dropProps(f.path)}
              // Links are draggable by default; a folder isn't something to drag.
              draggable={false}
              style={
                dropTarget === f.path
                  ? {
                      backgroundColor: 'var(--mantine-primary-color-light-hover)',
                      outline: '2px solid var(--mantine-primary-color-filled)',
                      outlineOffset: -2,
                    }
                  : undefined
              }
              leftSection={<Ico size={18} />}
              label={
                <Group justify="space-between" wrap="nowrap">
                  <Text truncate size="sm">
                    {f.name}
                  </Text>
                  {f.unseen && f.unseen > 0 ? (
                    <Badge size="sm" variant="filled" circle>
                      {f.unseen}
                    </Badge>
                  ) : null}
                </Group>
              }
            />
          );
        })}
      </Stack>
    </ScrollArea>
  );
}
