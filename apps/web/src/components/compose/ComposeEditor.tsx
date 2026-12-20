import { notifications } from '@mantine/notifications';
import { getUploadImageExtension, Link, RichTextEditor } from '@mantine/tiptap';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import { Placeholder } from '@tiptap/extensions';
import { useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useRef } from 'react';
import { readFileDataUrl } from '../../utils/composeDom';

/** Pasted or dropped images larger than this are attached instead of shown inline. */
export const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;

class ImageTooLargeError extends Error {}

const COLORS = [
  '#000000',
  '#495057',
  '#c92a2a',
  '#d9480f',
  '#e67700',
  '#2b8a3e',
  '#1864ab',
  '#5f3dc4',
  '#a61e4d',
];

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

  const takeNonImages = (files: FileList | null | undefined): boolean => {
    const others = Array.from(files ?? []).filter((f) => !f.type.startsWith('image/'));
    if (others.length && onAttachRef.current) {
      onAttachRef.current(others);
      return true;
    }
    return false;
  };

  return useEditor({
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    extensions: [
      StarterKit.configure({ link: false, codeBlock: false, code: false }),
      Link.configure({ openOnClick: false, autolink: true }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: false }),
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
    onUpdate: ({ editor }) => onChangeRef.current?.(editor.getHTML()),
  });
}

/** Formatting toolbar + editing area. `compact` trims the toolbar (signature editor). */
export function ComposeEditor({
  editor,
  compact = false,
  minHeight = 220,
  grow = false,
}: {
  editor: Editor | null;
  compact?: boolean;
  minHeight?: number;
  /** Fill the parent's height and scroll inside. */
  grow?: boolean;
}) {
  return (
    <RichTextEditor
      editor={editor}
      variant="subtle"
      style={grow ? { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 } : undefined}
    >
      <RichTextEditor.Toolbar>
        <RichTextEditor.ControlsGroup>
          <RichTextEditor.Bold />
          <RichTextEditor.Italic />
          <RichTextEditor.Underline />
          <RichTextEditor.Strikethrough />
          <RichTextEditor.ClearFormatting />
        </RichTextEditor.ControlsGroup>
        <RichTextEditor.ControlsGroup>
          <RichTextEditor.ColorPicker colors={COLORS} />
          <RichTextEditor.Highlight />
        </RichTextEditor.ControlsGroup>
        {!compact ? (
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.BulletList />
            <RichTextEditor.OrderedList />
            <RichTextEditor.Blockquote />
          </RichTextEditor.ControlsGroup>
        ) : null}
        {!compact ? (
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.AlignLeft />
            <RichTextEditor.AlignCenter />
            <RichTextEditor.AlignRight />
          </RichTextEditor.ControlsGroup>
        ) : null}
        <RichTextEditor.ControlsGroup>
          <RichTextEditor.Link />
          <RichTextEditor.Unlink />
          <RichTextEditor.ImageUpload />
        </RichTextEditor.ControlsGroup>
        {!compact ? (
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.Undo />
            <RichTextEditor.Redo />
          </RichTextEditor.ControlsGroup>
        ) : null}
      </RichTextEditor.Toolbar>
      <RichTextEditor.Content
        style={{
          minHeight,
          ...(grow ? { flex: 1, overflowY: 'auto' } : {}),
        }}
      />
    </RichTextEditor>
  );
}
