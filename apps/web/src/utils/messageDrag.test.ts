import type { MessageSummary } from '@jmail/shared';
import { describe, expect, it } from 'vitest';
import { draggedUids } from './messageDrag';

const row = (uid: number, thread?: number[]) =>
  ({
    uid,
    ...(thread ? { thread: { count: thread.length, uids: thread, participants: [] } } : {}),
  }) as unknown as MessageSummary;

describe('draggedUids', () => {
  it('takes only the row when it is not selected', () => {
    expect(draggedUids(row(1), new Set([2, 3]))).toEqual([1]);
  });
  it('takes the whole conversation', () => {
    expect(draggedUids(row(9, [4, 9]), new Set())).toEqual([4, 9]);
  });
  it('takes the whole selection when the row is part of it', () => {
    expect(draggedUids(row(2), new Set([2, 3, 50]))).toEqual([2, 3, 50]);
  });
});
