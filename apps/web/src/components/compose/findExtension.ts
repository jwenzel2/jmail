import { Extension } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { findInText } from '../../utils/findText';
import { eachTextblock } from './textblocks';

declare module '@tiptap/core' {
  interface EditorEvents {
    /** Ctrl+F was pressed in the editor. */
    openFind: undefined;
  }
}

interface Query {
  text: string;
  matchCase: boolean;
}

export interface FindState extends Query {
  matches: { from: number; to: number }[];
  /** Index of the highlighted match, -1 when there are none. */
  current: number;
}

const EMPTY: FindState = { text: '', matchCase: false, matches: [], current: -1 };
const key = new PluginKey<FindState>('jmailFind');

function search(doc: Node, { text, matchCase }: Query): FindState['matches'] {
  const matches: FindState['matches'] = [];
  if (!text) return matches;
  eachTextblock(doc, (block, start) => {
    for (const at of findInText(block, text, matchCase)) {
      matches.push({ from: start + at, to: start + at + text.length });
    }
  });
  return matches;
}

export function findState(view: EditorView): FindState {
  return key.getState(view.state) ?? EMPTY;
}

function reveal(view: EditorView, index: number): void {
  const match = findState(view).matches[index];
  if (!match) return;
  const { tr } = view.state;
  view.dispatch(
    tr
      .setSelection(TextSelection.create(tr.doc, match.from, match.to))
      .setMeta(key, { current: index })
      .setMeta('addToHistory', false),
  );
  // The editor isn't focused while the user types in the find box, so
  // ProseMirror's own scrollIntoView can't be relied on.
  const { node } = view.domAtPos(match.from);
  const element = node instanceof Element ? node : node.parentElement;
  element?.scrollIntoView({ block: 'center' });
}

export function setFindQuery(view: EditorView, query: Query): void {
  view.dispatch(view.state.tr.setMeta(key, { query }).setMeta('addToHistory', false));
  reveal(view, findState(view).current);
}

/** Moves to the next (1) or previous (-1) match, wrapping around. */
export function stepFind(view: EditorView, direction: 1 | -1): void {
  const { matches, current } = findState(view);
  if (matches.length) reveal(view, (current + direction + matches.length) % matches.length);
}

export function replaceCurrent(view: EditorView, replacement: string): void {
  const { matches, current } = findState(view);
  const match = matches[current];
  if (!match) return;
  view.dispatch(view.state.tr.insertText(replacement, match.from, match.to));
  // Go on after the inserted text, so a replacement containing the search text isn't found again.
  const next = findState(view).matches.findIndex((m) => m.from >= match.from + replacement.length);
  reveal(view, Math.max(next, 0));
}

/** Replaces every match as one undoable step; returns how many there were. */
export function replaceAll(view: EditorView, replacement: string): number {
  const { matches } = findState(view);
  if (!matches.length) return 0;
  const { tr } = view.state;
  // Last to first, so the earlier positions stay valid.
  for (const { from, to } of [...matches].reverse()) tr.insertText(replacement, from, to);
  view.dispatch(tr);
  return matches.length;
}

/** Find and replace; FindPanel is its user interface. */
export const Find = Extension.create({
  name: 'jmailFind',

  addKeyboardShortcuts() {
    return {
      'Mod-f': () => {
        this.editor.emit('openFind', undefined);
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key,
        state: {
          init: () => EMPTY,
          apply: (tr, value) => {
            const meta = tr.getMeta(key) as { query?: Query; current?: number } | undefined;
            if (!meta?.query && !(tr.docChanged && value.text)) {
              return meta?.current === undefined ? value : { ...value, current: meta.current };
            }
            const query = meta?.query ?? value;
            const matches = search(tr.doc, query);
            const current = matches.length
              ? Math.min(Math.max(meta?.query ? 0 : value.current, 0), matches.length - 1)
              : -1;
            return { text: query.text, matchCase: query.matchCase, matches, current };
          },
        },
        props: {
          decorations: (state) => {
            const found = key.getState(state);
            if (!found?.matches.length) return null;
            return DecorationSet.create(
              state.doc,
              found.matches.map((m, i) =>
                Decoration.inline(m.from, m.to, {
                  class: i === found.current ? 'jmail-find jmail-find-current' : 'jmail-find',
                }),
              ),
            );
          },
        },
      }),
    ];
  },
});
