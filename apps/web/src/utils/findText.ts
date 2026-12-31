/** Offsets of every non-overlapping occurrence of `needle`. */
export function findInText(text: string, needle: string, matchCase: boolean): number[] {
  if (!needle) return [];
  // A regular expression, because lower-casing can change a string's length
  // ("İ") and with it every offset after it.
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
  return Array.from(text.matchAll(pattern), (match) => match.index);
}
