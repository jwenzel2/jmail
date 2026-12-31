import type { Node } from '@tiptap/pm/model';

/**
 * Calls back with each block of text in the document. `start` is the document
 * position of the text's first character; images and line breaks count as one
 * character each, so offsets in the text can be added to it.
 */
export function eachTextblock(
  doc: Node,
  callback: (text: string, start: number, node: Node) => void,
): void {
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    callback(node.textBetween(0, node.content.size, undefined, '\ufffc'), pos + 1, node);
    return false;
  });
}
