// The packages' `exports` hide the dictionary files, hence the direct paths.
import gbAff from '../../../../node_modules/dictionary-en-gb/index.aff?url&no-inline';
import gbDic from '../../../../node_modules/dictionary-en-gb/index.dic?url&no-inline';
import usAff from '../../../../node_modules/dictionary-en/index.aff?url&no-inline';
import usDic from '../../../../node_modules/dictionary-en/index.dic?url&no-inline';
import { normalizeWord, type SpellLanguage } from '../../../utils/spelling';
import type { SpellRequest, SpellResponse } from './spell.worker';

const DICTIONARIES: Record<SpellLanguage, { affUrl: string; dicUrl: string }> = {
  'en-US': { affUrl: usAff, dicUrl: usDic },
  'en-GB': { affUrl: gbAff, dicUrl: gbDic },
};

type RequestBody = SpellRequest extends infer R
  ? R extends SpellRequest
    ? Omit<R, 'id'>
    : never
  : never;

/** Checks words against one dictionary in a worker. Nothing leaves the browser. */
export class SpellChecker {
  private readonly worker: Worker;
  private readonly loaded: Promise<unknown>;
  private readonly results = new Map<string, boolean>();
  private readonly waiting = new Map<
    number,
    { resolve: (result: string[]) => void; reject: (error: Error) => void }
  >();
  private nextId = 1;

  constructor(language: SpellLanguage) {
    this.worker = new Worker(new URL('./spell.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event: MessageEvent<SpellResponse>) => {
      const response = event.data;
      const waiter = this.waiting.get(response.id);
      this.waiting.delete(response.id);
      if (response.ok) waiter?.resolve(response.result);
      else waiter?.reject(new Error('Spell check failed'));
    };
    this.worker.onerror = () => {
      for (const { reject } of this.waiting.values()) reject(new Error('Spell checker crashed'));
      this.waiting.clear();
    };
    this.loaded = this.request({ type: 'load', ...DICTIONARIES[language] });
    // Reported through check(); don't also raise an unhandled rejection.
    this.loaded.catch(() => {});
  }

  private request(body: RequestBody): Promise<string[]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ ...body, id } as SpellRequest);
    });
  }

  /** True or false once known, undefined if the word hasn't been checked yet. */
  known(word: string): boolean | undefined {
    return this.results.get(normalizeWord(word));
  }

  /** Looks the words up, so that known() has an answer for each of them. */
  async check(words: string[]): Promise<void> {
    await this.loaded;
    const unique = [...new Set(words.map(normalizeWord))];
    const wrong = new Set(await this.request({ type: 'check', words: unique }));
    for (const word of unique) this.results.set(word, !wrong.has(word));
  }

  async suggest(word: string): Promise<string[]> {
    await this.loaded;
    return this.request({ type: 'suggest', word: normalizeWord(word) });
  }

  dispose(): void {
    this.worker.terminate();
  }
}

const checkers = new Map<SpellLanguage, SpellChecker>();

/** The shared checker for a language; its dictionary loads on first use. */
export function getSpellChecker(language: SpellLanguage): SpellChecker {
  let checker = checkers.get(language);
  if (!checker) {
    checker = new SpellChecker(language);
    checkers.set(language, checker);
  }
  return checker;
}

/** Drops a checker that failed, so that the next use starts a new one. */
export function resetSpellChecker(language: SpellLanguage): void {
  checkers.get(language)?.dispose();
  checkers.delete(language);
}
