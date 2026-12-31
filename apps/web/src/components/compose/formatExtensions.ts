import { Extension, type CommandProps } from '@tiptap/core';
import Highlight from '@tiptap/extension-highlight';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';

// Recipients see the message without our stylesheet, and most mail clients
// drop <style>, so everything visible has to be an inline style.

/**
 * Highlight written as <span style="background-color"> rather than <mark>,
 * which Outlook doesn't know. Reads both.
 */
export const MailHighlight = Highlight.extend({
  parseHTML() {
    return [
      { tag: 'mark' },
      {
        tag: 'span',
        // The same span can carry the font and text colour too.
        consuming: false,
        priority: 60,
        getAttrs: (element) => {
          const color = element.style.backgroundColor;
          // Web pages set a white background on ordinary text.
          return color && !/^(white|transparent|rgb\(255, 255, 255\)|rgba\(.*, 0\))$/.test(color)
            ? null
            : false;
        },
      },
    ];
  },
  renderHTML({ mark }) {
    const color = (mark.attrs.color as string | null) || '#ffec99';
    return ['span', { 'data-color': color, style: `background-color: ${color}` }, 0];
  },
}).configure({ multicolor: true });

const NEW_CELL_STYLE = 'border: 1px solid #adb5bd; padding: 6px 8px; vertical-align: top';
/** What a pasted cell keeps of its own look; anything else could disturb the page around it. */
const KEPT_CELL_STYLES = [
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'background-color',
  'vertical-align',
];

/** New cells get borders; pasted ones (a signature's layout table) keep their own style. */
const cellLook = {
  look: {
    default: NEW_CELL_STYLE,
    parseHTML: (element: HTMLElement) =>
      KEPT_CELL_STYLES.map((name) => [name, element.style.getPropertyValue(name)])
        .filter(([, value]) => value && !value.includes('url('))
        .map(([name, value]) => `${name}: ${value}`)
        .join('; '),
    renderHTML: ({ look }: Record<string, unknown>) => (look ? { style: look } : {}),
  },
};

export const tableExtensions = [
  Table.configure({
    resizable: true,
    HTMLAttributes: { style: 'border-collapse: collapse' },
  }),
  TableRow,
  TableCell.extend({
    addAttributes() {
      return { ...this.parent?.(), ...cellLook };
    },
  }),
  TableHeader.extend({
    addAttributes() {
      return { ...this.parent?.(), ...cellLook };
    },
  }),
];

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    jmailIndent: {
      /** Nests a list item, or moves paragraphs one step right. */
      indent: () => ReturnType;
      /** Reverses indent. */
      outdent: () => ReturnType;
    };
  }
}

const INDENT_PX = 40;
const MAX_INDENT = 8;
const INDENTED = ['paragraph', 'heading'];

export const Indent = Extension.create({
  name: 'jmailIndent',

  addGlobalAttributes() {
    return [
      {
        types: INDENTED,
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element: HTMLElement) => {
              const margin = /^(\d+(?:\.\d+)?)px$/.exec(element.style.marginLeft);
              return margin ? Math.min(MAX_INDENT, Math.round(Number(margin[1]) / INDENT_PX)) : 0;
            },
            renderHTML: ({ indent }: Record<string, unknown>) =>
              indent ? { style: `margin-left: ${Number(indent) * INDENT_PX}px` } : {},
          },
        },
      },
    ];
  },

  addCommands() {
    const shift =
      (by: 1 | -1) =>
      () =>
      ({ editor, state, tr, dispatch, commands }: CommandProps) => {
        if (editor.isActive('listItem')) {
          return by > 0 ? commands.sinkListItem('listItem') : commands.liftListItem('listItem');
        }
        let changed = false;
        const { from, to } = state.selection;
        state.doc.nodesBetween(from, to, (node, pos) => {
          if (!INDENTED.includes(node.type.name)) return;
          const before = node.attrs.indent as number;
          const after = Math.min(MAX_INDENT, Math.max(0, before + by));
          if (after === before) return;
          changed = true;
          if (dispatch) tr.setNodeAttribute(pos, 'indent', after);
        });
        return changed;
      };
    return { indent: shift(1), outdent: shift(-1) };
  },

  addKeyboardShortcuts() {
    return {
      'Mod-]': () => this.editor.commands.indent(),
      'Mod-[': () => this.editor.commands.outdent(),
    };
  },
});
