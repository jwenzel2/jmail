import type { UserPrefs } from '@jmail/shared';

type SpellPref = UserPrefs['compose']['spellcheck'];
export type SpellLanguage = 'en-US' | 'en-GB';
/** A built-in dictionary, the browser's own checker, or nothing. */
export type SpellEngine = SpellLanguage | 'browser' | 'off';

/**
 * The checker to use. `auto` takes the built-in dictionary that matches an
 * English browser and leaves other languages to the browser's checker.
 */
export function resolveSpellEngine(pref: SpellPref, browserLanguage: string): SpellEngine {
  if (pref !== 'auto') return pref;
  if (!/^en\b/i.test(browserLanguage)) return 'browser';
  return /^en-(gb|ie|au|nz|za|in)\b/i.test(browserLanguage) ? 'en-GB' : 'en-US';
}

export interface WordMatch {
  word: string;
  /** Offset in the text. */
  start: number;
  end: number;
}

// Things that contain letters but aren't prose: URLs, email addresses, host
// and file names, paths, and anything with a digit or underscore in it.
const NOT_PROSE =
  /\b[a-z][a-z0-9+.-]*:\/\/\S+|\S+@\S+|[^\s/]*\/[^\s/]*\/\S*|\b[\p{L}\d-]+(?:\.[\p{L}\d-]+)+|[\p{L}'’]*[\d_][\p{L}\d_'’]*/giu;
const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;

/** The words of `text` worth checking against an English dictionary. */
export function wordsToCheck(text: string): WordMatch[] {
  // Blank out what should be skipped, keeping every offset.
  const prose = text.replace(NOT_PROSE, (m) => ' '.repeat(m.length));
  const out: WordMatch[] = [];
  for (const match of prose.matchAll(WORD)) {
    const word = match[0];
    if (word.length < 2) continue;
    // Acronyms, and words in other scripts.
    if (word === word.toUpperCase() || !/^[\p{Script=Latin}\p{M}'’]+$/u.test(word)) continue;
    out.push({ word, start: match.index, end: match.index + word.length });
  }
  return out;
}

/** The form words are looked up in: straight apostrophes, composed accents. */
export function normalizeWord(word: string): string {
  return word.replace(/’/g, "'").normalize('NFC');
}

/** Key for the personal dictionary, which ignores case and a possessive 's. */
export function dictionaryKey(word: string): string {
  return normalizeWord(word).toLowerCase().replace(/'s$/, '');
}
