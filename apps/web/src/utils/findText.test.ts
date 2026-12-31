import { describe, expect, it } from 'vitest';
import { findInText } from './findText';

describe('findInText', () => {
  it('ignores case unless asked not to', () => {
    expect(findInText('One one ONE', 'one', false)).toEqual([0, 4, 8]);
    expect(findInText('One one ONE', 'one', true)).toEqual([4]);
  });
  it('treats special characters literally', () => {
    expect(findInText('a.c abc $5 (x)', 'a.c', false)).toEqual([0]);
    expect(findInText('a.c abc $5 (x)', '(x)', false)).toEqual([11]);
  });
  it('keeps offsets right after characters whose lower case is longer', () => {
    expect(findInText('İ cat', 'CAT', false)).toEqual([2]);
  });
  it('finds nothing for an empty search', () => {
    expect(findInText('abc', '', false)).toEqual([]);
  });
});
