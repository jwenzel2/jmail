import { Extension } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { dictionaryKey, wordsToCheck, type SpellEngine } from '../../../utils/spelling';
import { eachTextblock } from '../textblocks';
import { getSpellChecker, resetSpellChecker, type SpellChecker } from './spellChecker';

/** A misspelled word the user asked about, and where to show the menu. */
export interface SpellTarget {
  from: number;
  to: number;
  word: string;
  x: number;
  y: number;
}

declare module '@tiptap/core' {
  interface EditorEvents {
    spellMenu: SpellTarget;
  }
}

export interface SpellSettings {
  engine: SpellEngine;
  /** Keys (see dictionaryKey) of words never to flag. */
  ignored: Set<string>;
}

const CHECK_DELAY_MS = 250;
const key = new PluginKey<DecorationSet>('jmailSpellcheck');

/** Re-checks after the settings changed. */
export function refreshSpelling(view: EditorView): void {
  view.dispatch(view.state.tr.setMeta(key, { refresh: true }).setMeta('addToHistory', false));
}

interface FoundWord {
  word: string;
  from: number;
  to: number;
}

function documentWords(doc: Node): FoundWord[] {
  const words: FoundWord[] = [];
  const { code, link } = doc.type.schema.marks;
  eachTextblock(doc, (text, start, node) => {
    if (node.type.spec.code) return;
    for (const match of wordsToCheck(text)) {
      const from = start + match.start;
      const to = start + match.end;
      if (code && doc.rangeHasMark(from, to, code)) continue;
      if (link && doc.rangeHasMark(from, to, link)) continue;
      words.push({ word: match.word, from, to });
    }
  });
  return words;
}

/** Underlines misspelled words, using the settings at the time of each check. */
class SpellcheckView {
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The dictionary isn't loaded until the user first works in the editor. */
  private active = false;
  private typing = false;
  private destroyed = false;

  constructor(
    private readonly view: EditorView,
    private readonly settings: () => SpellSettings,
    private readonly onUnavailable: () => void,
  ) {}

  activate() {
    if (this.active) return;
    this.active = true;
    this.schedule();
  }

  schedule(delay = CHECK_DELAY_MS) {
    clearTimeout(this.timer);
    if (this.active) this.timer = setTimeout(() => void this.run(), delay);
  }

  edited(docChanged: boolean) {
    this.typing = docChanged;
    this.schedule();
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.timer);
  }

  private async run(): Promise<void> {
    const { engine } = this.settings();
    if (engine === 'browser' || engine === 'off') {
      this.show([]);
      return;
    }
    // Redrawing would interrupt an input method that is composing a character.
    if (this.view.composing) {
      this.schedule();
      return;
    }

    const words = documentWords(this.view.state.doc);
    const checker = getSpellChecker(engine);
    const unchecked = words.filter((w) => checker.known(w.word) === undefined);
    if (unchecked.length) {
      try {
        await checker.check(unchecked.map((w) => w.word));
      } catch {
        resetSpellChecker(engine);
        if (!this.destroyed) this.onUnavailable();
        return;
      }
      // The text or the settings may have changed meanwhile, so start over.
      if (!this.destroyed) this.schedule(0);
      return;
    }
    this.show(this.misspelled(words, checker));
  }

  private misspelled(words: FoundWord[], checker: SpellChecker): FoundWord[] {
    const { ignored } = this.settings();
    const { selection } = this.view.state;
    return words.filter(
      ({ word, to }) =>
        checker.known(word) === false &&
        !ignored.has(dictionaryKey(word)) &&
        // Don't flag a word that is still being typed.
        !(this.typing && selection.empty && selection.head === to),
    );
  }

  private show(words: FoundWord[]) {
    const shown = key.getState(this.view.state)?.find() ?? [];
    const same =
      shown.length === words.length &&
      words.every((w, i) => shown[i]?.from === w.from && shown[i]?.to === w.to);
    if (same) return;
    const decorations = DecorationSet.create(
      this.view.state.doc,
      words.map((w) => Decoration.inline(w.from, w.to, { class: 'jmail-misspelled' })),
    );
    this.view.dispatch(
      this.view.state.tr.setMeta(key, { decorations }).setMeta('addToHistory', false),
    );
  }
}

export const Spellcheck = Extension.create<{
  settings: () => SpellSettings;
  onUnavailable: () => void;
}>({
  name: 'jmailSpellcheck',

  addOptions() {
    return { settings: () => ({ engine: 'off', ignored: new Set() }), onUnavailable: () => {} };
  },

  addProseMirrorPlugins() {
    const { editor, options } = this;
    let spell: SpellcheckView | null = null;

    /** Opens the menu for the misspelled word at a position, if there is one. */
    const openMenu = (view: EditorView, pos: number, point?: { x: number; y: number }) => {
      const found = key.getState(view.state)?.find(pos, pos)[0];
      if (!found) return false;
      const { from, to } = found;
      const at = view.coordsAtPos(from);
      editor.emit('spellMenu', {
        from,
        to,
        word: view.state.doc.textBetween(from, to),
        x: point?.x ?? at.left,
        y: point?.y ?? at.bottom,
      });
      return true;
    };

    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, value) => {
            const meta = tr.getMeta(key) as { decorations?: DecorationSet } | undefined;
            return meta?.decorations ?? (tr.docChanged ? value.map(tr.mapping, tr.doc) : value);
          },
        },
        view: (view) => {
          const current = new SpellcheckView(view, options.settings, options.onUnavailable);
          spell = current;
          return {
            update: (_view, previous) => {
              const docChanged = !previous.doc.eq(view.state.doc);
              if (docChanged || !previous.selection.eq(view.state.selection)) {
                current.edited(docChanged);
              }
            },
            destroy: () => {
              current.destroy();
              if (spell === current) spell = null;
            },
          };
        },
        appendTransaction: (transactions) => {
          const refresh = transactions.some(
            (tr) => (tr.getMeta(key) as { refresh?: boolean } | undefined)?.refresh,
          );
          if (refresh) spell?.schedule();
          return null;
        },
        props: {
          decorations: (state) => key.getState(state),
          handleDOMEvents: {
            focus: () => {
              spell?.activate();
              return false;
            },
            contextmenu: (view, event) => {
              // Shift gives the browser's own menu, as in other web editors.
              if (event.shiftKey) return false;
              // The menu key reports no useful pointer position.
              const fromKeyboard = event.button !== 2 && event.clientX === 0;
              const pos = fromKeyboard
                ? view.state.selection.head
                : view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
              if (pos === undefined) return false;
              const point = fromKeyboard ? undefined : { x: event.clientX, y: event.clientY };
              if (!openMenu(view, pos, point)) return false;
              event.preventDefault();
              return true;
            },
          },
        },
      }),
    ];
  },
});
