import { notifications } from '@mantine/notifications';
import { getUploadImageExtension, Link, RichTextEditor } from '@mantine/tiptap';
import Image from '@tiptap/extension-image';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import TextAlign from '@tiptap/extension-text-align';
import { Color, FontFamily, FontSize, TextStyle } from '@tiptap/extension-text-style';
import { Placeholder } from '@tiptap/extensions';
import { useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useRef, useState } from 'react';
import { readFileDataUrl } from '../../utils/composeDom';
import { EditorToolbar } from './EditorToolbar';
import { Find } from './findExtension';
import { FindPanel } from './FindPanel';
import { Indent, MailHighlight, tableExtensions } from './formatExtensions';
import { SpellMenu } from './spell/SpellMenu';
import { Spellcheck } from './spell/spellcheckExtension';
import { useRefreshSpelling, useSpelling } from './spell/useSpelling';

/** Pasted or dropped images larger than this are attached instead of shown inline. */
export const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;

class ImageTooLargeError extends Error {}

const MONOSPACE = 'Consolas, Menlo, monospace';

export function useComposeEditor({
  content,
  placeholder,
  onChange,
  onAttachFiles,
}: {
  content: string;
  placeholder?: string;
  onChange?: (html: string) => void;
  /** Non-image files (and oversized images) pasted or dropped into the editor. */
  onAttachFiles?: (files: File[]) => void;
}): Editor | null {
  // Handlers change every render; the editor is built once, so read them via refs.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onAttachRef = useRef(onAttachFiles);
  onAttachRef.current = onAttachFiles;

  const { settings, settingsRef, onUnavailable } = useSpelling();

  const takeNonImages = (files: FileList | null | undefined): boolean => {
    const others = Array.from(files ?? []).filter((f) => !f.type.startsWith('image/'));
    if (others.length && onAttachRef.current) {
      onAttachRef.current(others);
      return true;
    }
    return false;
  };

  const editor = useEditor({
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    extensions: [
      // Inline styles, because recipients don't get our stylesheet.
      StarterKit.configure({
        link: false,
        code: { HTMLAttributes: { style: `font-family: ${MONOSPACE}` } },
        codeBlock: {
          HTMLAttributes: {
            style: `font-family: ${MONOSPACE}; background-color: #f1f3f5; color: #212529; padding: 8px; white-space: pre-wrap`,
          },
        },
        blockquote: {
          HTMLAttributes: {
            style: 'margin: 0 0 0 0.8ex; border-left: 2px solid #ced4da; padding-left: 1ex',
          },
        },
      }),
      Link.configure({ openOnClick: false, autolink: true }),
      TextStyle,
      Color,
      FontFamily,
      FontSize,
      MailHighlight,
      Subscript,
      Superscript,
      Indent,
      ...tableExtensions,
      Find,
      Spellcheck.configure({ settings: () => settingsRef.current, onUnavailable }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Placeholder.configure({ placeholder: placeholder ?? '' }),
      getUploadImageExtension(
        Image.configure({
          inline: true,
          allowBase64: true,
          // Drag a corner or edge to resize; the size is saved as width/height.
          resize: {
            enabled: true,
            directions: ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'left', 'right'],
            minWidth: 32,
            minHeight: 32,
            alwaysPreserveAspectRatio: true,
          },
          // Mail clients that cap image width (phones) keep the proportions.
          HTMLAttributes: { style: 'max-width: 100%; height: auto;' },
        }),
        {
          onImageUpload: async (file: File) => {
            if (file.size > MAX_INLINE_IMAGE_BYTES) throw new ImageTooLargeError();
            return { src: await readFileDataUrl(file), alt: file.name };
          },
          onImageUploadError: (file: File, error: unknown) => {
            if (error instanceof ImageTooLargeError && onAttachRef.current) {
              onAttachRef.current([file]);
              notifications.show({
                message: `${file.name} is large, so it was attached instead of shown inline.`,
              });
              return;
            }
            notifications.show({ color: 'red', message: `Could not insert ${file.name}.` });
          },
        },
      ),
    ],
    content,
    editorProps: {
      // The browser's checker would underline words twice, so it is on only
      // when it is the one in use.
      attributes: () => ({ spellcheck: String(settingsRef.current.engine === 'browser') }),
      // Images are handled by the image extension; other files become attachments.
      handlePaste: (_view, event) => {
        takeNonImages(event.clipboardData?.files);
        return false;
      },
      handleDrop: (_view, event) => {
        const handled = takeNonImages((event as DragEvent).dataTransfer?.files);
        if (handled) event.preventDefault();
        return false;
      },
    },
    onUpdate: ({ editor: updated }) => onChangeRef.current?.(updated.getHTML()),
  });
  useRefreshSpelling(editor, settings);
  return editor;
}

/** Formatting toolbar + editing area. `compact` trims the toolbar (signature editor). */
export function ComposeEditor({
  editor,
  compact = false,
  minHeight = 220,
}: {
  editor: Editor | null;
  compact?: boolean;
  minHeight?: number;
}) {
  const [finding, setFinding] = useState(false);
  const { engine, learn, ignore } = useSpelling();

  useEffect(() => {
    if (!editor || compact) return;
    const open = () => setFinding(true);
    editor.on('openFind', open);
    return () => {
      editor.off('openFind', open);
    };
  }, [editor, compact]);

  return (
    <RichTextEditor editor={editor} variant="subtle">
      {editor ? (
        <EditorToolbar editor={editor} compact={compact} onFind={() => setFinding(true)} />
      ) : null}
      {editor && finding ? <FindPanel editor={editor} onClose={() => setFinding(false)} /> : null}
      <RichTextEditor.Content style={{ minHeight }} />
      {editor && (engine === 'en-US' || engine === 'en-GB') ? (
        <SpellMenu editor={editor} language={engine} onLearn={learn} onIgnore={ignore} />
      ) : null}
    </RichTextEditor>
  );
}
