import { notifications } from '@mantine/notifications';
import type { Editor } from '@tiptap/react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { usePrefs, useUpdatePrefs } from '../../../hooks/usePrefs';
import { dictionaryKey, normalizeWord, resolveSpellEngine } from '../../../utils/spelling';
import { refreshSpelling, type SpellSettings } from './spellcheckExtension';

// Words ignored until the page is reloaded, shared by all editors.
let ignoredWords: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function ignoreWord(word: string): void {
  ignoredWords = new Set([...ignoredWords, dictionaryKey(word)]);
  listeners.forEach((listener) => listener());
}

/** The user's spell check settings, in the form the editor extension reads them. */
export function useSpelling() {
  const { spellcheck, dictionary } = usePrefs().compose;
  const updatePrefs = useUpdatePrefs();
  const ignored = useSyncExternalStore(subscribe, () => ignoredWords);
  // Without its dictionary files, fall back to the checker in the browser.
  const [unavailable, setUnavailable] = useState(false);

  const preferred = resolveSpellEngine(spellcheck, navigator.language);
  const engine = unavailable && preferred !== 'off' ? 'browser' : preferred;
  const settings = useMemo<SpellSettings>(
    () => ({ engine, ignored: new Set([...ignored, ...dictionary.map(dictionaryKey)]) }),
    [engine, ignored, dictionary],
  );
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const learn = useCallback(
    (word: string) => {
      const entry = normalizeWord(word).replace(/'s$/i, '');
      updatePrefs({ compose: { dictionary: [...dictionary, entry] } });
    },
    [dictionary, updatePrefs],
  );
  const onUnavailable = useCallback(() => {
    setUnavailable(true);
    notifications.show({
      color: 'yellow',
      message: 'The spelling dictionary could not be loaded. Using your browser’s spell checker.',
    });
  }, []);

  return { engine, settings, settingsRef, learn, ignore: ignoreWord, onUnavailable };
}

/** Applies changed settings to an open editor. */
export function useRefreshSpelling(editor: Editor | null, settings: SpellSettings): void {
  useEffect(() => {
    if (editor && !editor.isDestroyed) refreshSpelling(editor.view);
  }, [editor, settings]);
}
