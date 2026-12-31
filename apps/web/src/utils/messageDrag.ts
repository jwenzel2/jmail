import type { MessageSummary } from '@jmail/shared';
import { rowUids } from './conversations';

/** Messages being dragged out of the list. */
export interface MessageDrag {
  folder: string;
  uids: number[];
}

/** Marks our drags, so folders ignore files and text dragged over them. */
export const MESSAGE_DRAG_TYPE = 'application/x-jmail-messages';

/**
 * What dragging a row takes along: the whole selection if the row is part of
 * it, otherwise just the row, with every message of its conversation.
 */
export function draggedUids(row: MessageSummary, selected: ReadonlySet<number>): number[] {
  const uids = rowUids(row);
  return uids.some((uid) => selected.has(uid)) ? [...selected] : uids;
}

export function messageCount(count: number): string {
  return `${count} message${count === 1 ? '' : 's'}`;
}

/** Shows a small label at the pointer instead of a picture of the row. */
export function setDragLabel(transfer: DataTransfer, text: string): void {
  const label = document.createElement('div');
  label.textContent = text;
  label.style.cssText =
    'position:fixed;top:-100px;left:0;padding:6px 12px;border-radius:6px;font-size:13px;' +
    'font-weight:600;white-space:nowrap;color:var(--mantine-color-white);' +
    'background:var(--mantine-primary-color-filled)';
  document.body.append(label);
  transfer.setDragImage(label, -12, -4);
  // The browser takes its picture right after the event.
  setTimeout(() => label.remove(), 0);
}
