import { describe, expect, it } from 'vitest';
import { dictionaryKey, resolveSpellEngine, wordsToCheck } from './spelling';

const words = (text: string) => wordsToCheck(text).map((w) => w.word);

describe('resolveSpellEngine', () => {
  it('picks the English dictionary that matches the browser', () => {
    expect(resolveSpellEngine('auto', 'en-US')).toBe('en-US');
    expect(resolveSpellEngine('auto', 'en')).toBe('en-US');
    expect(resolveSpellEngine('auto', 'en-AU')).toBe('en-GB');
  });
  it('leaves other languages to the browser', () => {
    expect(resolveSpellEngine('auto', 'de-DE')).toBe('browser');
  });
  it('honours an explicit choice', () => {
    expect(resolveSpellEngine('en-GB', 'de-DE')).toBe('en-GB');
    expect(resolveSpellEngine('off', 'en-US')).toBe('off');
  });
});

describe('wordsToCheck', () => {
  it('finds words with their offsets', () => {
    expect(wordsToCheck('Helo, wrld!')).toEqual([
      { word: 'Helo', start: 0, end: 4 },
      { word: 'wrld', start: 6, end: 10 },
    ]);
  });
  it('keeps contractions whole and splits hyphenated words', () => {
    expect(words("don't won’t well-known")).toEqual(["don't", 'won’t', 'well', 'known']);
  });
  it('skips addresses, links, file names, codes and acronyms', () => {
    expect(
      words('see https://exmple.com/pth jo@exmple.com foo.txt /usr/lcl/bin abc123 a_b NASA ok'),
    ).toEqual(['see', 'ok']);
  });
  it('still checks the last word of a sentence', () => {
    expect(words('the end. Nxt one.')).toEqual(['the', 'end', 'Nxt', 'one']);
  });
  it('skips words in other scripts', () => {
    expect(words('привет hello 你好')).toEqual(['hello']);
  });
});

describe('dictionaryKey', () => {
  it('ignores case, apostrophe style and possessives', () => {
    expect(dictionaryKey('Wenzel’s')).toBe('wenzel');
    expect(dictionaryKey('jmail')).toBe(dictionaryKey('JMail'));
  });
});
