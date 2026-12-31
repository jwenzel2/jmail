import {
  Box,
  Button,
  ColorSwatch,
  Group,
  Menu,
  Modal,
  Popover,
  SimpleGrid,
  Text,
  Textarea,
  UnstyledButton,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { RichTextEditor } from '@mantine/tiptap';
import {
  IconAlignCenter,
  IconAlignJustified,
  IconAlignLeft,
  IconAlignRight,
  IconBlockquote,
  IconCheck,
  IconChevronDown,
  IconCode,
  IconDots,
  IconHighlight,
  IconIndentDecrease,
  IconIndentIncrease,
  IconMoodSmile,
  IconSearch,
  IconSourceCode,
  IconSubscript,
  IconSuperscript,
  IconLineDashed,
} from '@tabler/icons-react';
import { useEditorState, type Editor } from '@tiptap/react';
import { useState, type ReactNode } from 'react';

const TEXT_COLORS = [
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
const HIGHLIGHTS = [
  ['Yellow', '#ffec99'],
  ['Green', '#b2f2bb'],
  ['Blue', '#a5d8ff'],
  ['Pink', '#fcc2d7'],
  ['Orange', '#ffd8a8'],
  ['Purple', '#d0bfff'],
  ['Red', '#ffc9c9'],
  ['Gray', '#dee2e6'],
] as const;

// Fonts found on practically every computer and phone, with fallbacks: the
// recipient's device has to have them.
const FONTS = [
  ['Arial', 'Arial, Helvetica, sans-serif'],
  ['Comic Sans', '"Comic Sans MS", cursive'],
  ['Courier New', '"Courier New", Courier, monospace'],
  ['Georgia', 'Georgia, serif'],
  ['Tahoma', 'Tahoma, Geneva, sans-serif'],
  ['Times New Roman', '"Times New Roman", Times, serif'],
  ['Trebuchet', '"Trebuchet MS", sans-serif'],
  ['Verdana', 'Verdana, Geneva, sans-serif'],
] as const;
const SIZES = [
  ['Small', '12px'],
  ['Large', '20px'],
  ['Huge', '28px'],
] as const;

const SYMBOLS = [
  '😀 😄 😂 🙂 😉 😊 😍 😘 😎 🤔 😅 😢 😭 😡 😱 😴 🙄 😬 🤗 🤝'.split(' '),
  '👍 👎 👏 🙏 💪 👋 ✌️ 👌 ❤️ 💔 🎉 🎂 🎁 🔥 ⭐ ✅ ❌ ⚠️ ☀️ ☕'.split(' '),
  '— – … • · ° § ¶ © ® ™ € £ ¥ ¢ ± × ÷ ≈ ≠ ≤ ≥ ½ ¼ → ← ↑ ↓ ✓ ✗'.split(' '),
];

// Above the compose window (200) and its full-screen backdrop.
const POPUP = { withinPortal: true, zIndex: 400, shadow: 'md' } as const;

/** First family of a font-family value, for comparing what the browser rewrote. */
const firstFont = (value: string) => value.split(',')[0]!.replace(/["']/g, '').trim().toLowerCase();

const check = (active: boolean) => (active ? <IconCheck size={14} /> : <Box w={14} />);

/** A toolbar button that opens a menu. */
function ToolbarMenu({
  label,
  text,
  width,
  children,
}: {
  label: string;
  text: ReactNode;
  width?: number;
  children: ReactNode;
}) {
  return (
    <Menu {...POPUP} position="bottom-start">
      <Menu.Target>
        <RichTextEditor.Control aria-label={label} title={label} px={4} style={{ width: 'auto' }}>
          <Text component="span" size="xs" w={width} truncate ta="left">
            {text}
          </Text>
          <IconChevronDown size={12} />
        </RichTextEditor.Control>
      </Menu.Target>
      <Menu.Dropdown mah={320} style={{ overflowY: 'auto' }}>
        {children}
      </Menu.Dropdown>
    </Menu>
  );
}

const STYLES = [
  ['Normal text', 0],
  ['Heading 1', 1],
  ['Heading 2', 2],
  ['Heading 3', 3],
] as const;

function StyleMenu({ editor }: { editor: Editor }) {
  const level = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e.isActive('heading') ? (e.getAttributes('heading').level as number) : 0,
  });
  return (
    <ToolbarMenu
      label="Paragraph style"
      width={72}
      text={STYLES.find(([, l]) => l === level)?.[0] ?? `Heading ${level}`}
    >
      {STYLES.map(([name, l]) => (
        <Menu.Item
          key={name}
          leftSection={check(l === level)}
          onClick={() => {
            const chain = editor.chain().focus();
            (l === 0 ? chain.setParagraph() : chain.setHeading({ level: l })).run();
          }}
        >
          <Text fw={l ? 700 : undefined} size={(['sm', 'xl', 'lg', 'md'] as const)[l]}>
            {name}
          </Text>
        </Menu.Item>
      ))}
    </ToolbarMenu>
  );
}

function FontMenu({ editor }: { editor: Editor }) {
  const family = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      firstFont((e.getAttributes('textStyle').fontFamily as string | null) ?? ''),
  });
  const current = FONTS.find(([, value]) => firstFont(value) === family);
  return (
    <ToolbarMenu label="Font" width={64} text={current?.[0] ?? (family || 'Font')}>
      <Menu.Item
        leftSection={check(!family)}
        onClick={() => editor.chain().focus().unsetFontFamily().run()}
      >
        Default
      </Menu.Item>
      {FONTS.map(([name, value]) => (
        <Menu.Item
          key={name}
          leftSection={check(name === current?.[0])}
          onClick={() => editor.chain().focus().setFontFamily(value).run()}
        >
          <span style={{ fontFamily: value }}>{name}</span>
        </Menu.Item>
      ))}
    </ToolbarMenu>
  );
}

function SizeMenu({ editor }: { editor: Editor }) {
  const size = useEditorState({
    editor,
    selector: ({ editor: e }) => (e.getAttributes('textStyle').fontSize as string | null) ?? '',
  });
  const current = SIZES.find(([, value]) => value === size);
  return (
    <ToolbarMenu label="Font size" width={40} text={current?.[0] ?? (size || 'Normal')}>
      {([SIZES[0], ['Normal', ''], SIZES[1], SIZES[2]] as const).map(([name, value]) => (
        <Menu.Item
          key={name}
          leftSection={check(value === size)}
          onClick={() => {
            const chain = editor.chain().focus();
            (value ? chain.setFontSize(value) : chain.unsetFontSize()).run();
          }}
        >
          <span style={{ fontSize: value || undefined }}>{name}</span>
        </Menu.Item>
      ))}
    </ToolbarMenu>
  );
}

const ALIGNMENTS = [
  ['left', 'Align left', IconAlignLeft],
  ['center', 'Align center', IconAlignCenter],
  ['right', 'Align right', IconAlignRight],
  ['justify', 'Justify', IconAlignJustified],
] as const;

function AlignMenu({ editor }: { editor: Editor }) {
  const align = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      ALIGNMENTS.find(([value]) => e.isActive({ textAlign: value }))?.[0] ?? 'left',
  });
  const Icon = ALIGNMENTS.find(([value]) => value === align)![2];
  return (
    <ToolbarMenu label="Alignment" text={<Icon size={16} style={{ display: 'block' }} />}>
      {ALIGNMENTS.map(([value, name, ItemIcon]) => (
        <Menu.Item
          key={value}
          leftSection={<ItemIcon size={16} />}
          rightSection={check(value === align)}
          onClick={() => editor.chain().focus().setTextAlign(value).run()}
        >
          {name}
        </Menu.Item>
      ))}
    </ToolbarMenu>
  );
}

function HighlightPicker({ editor }: { editor: Editor }) {
  const [opened, { toggle, close }] = useDisclosure(false);
  const active = useEditorState({ editor, selector: ({ editor: e }) => e.isActive('highlight') });
  return (
    <Popover {...POPUP} opened={opened} onChange={close} trapFocus>
      <Popover.Target>
        <RichTextEditor.Control
          aria-label="Highlight color"
          title="Highlight color"
          active={active}
          onClick={toggle}
        >
          <IconHighlight size={16} />
        </RichTextEditor.Control>
      </Popover.Target>
      <Popover.Dropdown p="xs">
        <SimpleGrid cols={4} spacing={6}>
          {HIGHLIGHTS.map(([name, color]) => (
            <ColorSwatch
              key={color}
              component="button"
              type="button"
              size={24}
              color={color}
              aria-label={`${name} highlight`}
              title={name}
              style={{ cursor: 'pointer' }}
              onClick={() => {
                close();
                editor.chain().focus().setHighlight({ color }).run();
              }}
            />
          ))}
        </SimpleGrid>
        <Button
          mt="xs"
          fullWidth
          size="compact-xs"
          variant="default"
          onClick={() => {
            close();
            editor.chain().focus().unsetHighlight().run();
          }}
        >
          No highlight
        </Button>
      </Popover.Dropdown>
    </Popover>
  );
}

function SymbolPicker({ editor }: { editor: Editor }) {
  const [opened, { toggle, close }] = useDisclosure(false);
  return (
    <Popover {...POPUP} opened={opened} onChange={close} trapFocus>
      <Popover.Target>
        <RichTextEditor.Control
          aria-label="Emoji and symbols"
          title="Emoji and symbols"
          onClick={toggle}
        >
          <IconMoodSmile size={16} />
        </RichTextEditor.Control>
      </Popover.Target>
      <Popover.Dropdown p="xs">
        {SYMBOLS.map((symbols) => (
          <SimpleGrid key={symbols[0]} cols={10} spacing={2} mb="xs">
            {symbols.map((symbol) => (
              <UnstyledButton
                key={symbol}
                w={28}
                h={28}
                ta="center"
                fz="lg"
                aria-label={`Insert ${symbol}`}
                onClick={() => {
                  close();
                  editor.chain().focus().insertContent(symbol).run();
                }}
              >
                {symbol}
              </UnstyledButton>
            ))}
          </SimpleGrid>
        ))}
      </Popover.Dropdown>
    </Popover>
  );
}

/** Edits the message's HTML. Only what the editor supports is kept, so scripts never are. */
function SourceModal({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [html, setHtml] = useState(() => editor.getHTML());
  return (
    <Modal opened onClose={onClose} title="Edit HTML" size="xl" zIndex={400}>
      <Textarea
        aria-label="HTML source"
        description="Tags and attributes the editor doesn't support are removed."
        autosize
        minRows={12}
        maxRows={24}
        spellCheck={false}
        value={html}
        onChange={(e) => setHtml(e.currentTarget.value)}
        styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
      />
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button
          onClick={() => {
            editor.commands.setContent(html, { emitUpdate: true });
            onClose();
          }}
        >
          Apply
        </Button>
      </Group>
    </Modal>
  );
}

function MoreMenu({ editor, onFind }: { editor: Editor; onFind: () => void }) {
  const [sourceOpened, source] = useDisclosure(false);
  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      blockquote: e.isActive('blockquote'),
      codeBlock: e.isActive('codeBlock'),
      subscript: e.isActive('subscript'),
      superscript: e.isActive('superscript'),
    }),
  });
  return (
    <>
      <Menu {...POPUP} position="bottom-end">
        <Menu.Target>
          <RichTextEditor.Control aria-label="More formatting" title="More formatting">
            <IconDots size={16} />
          </RichTextEditor.Control>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item
            leftSection={<IconBlockquote size={16} />}
            rightSection={check(active.blockquote)}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
          >
            Quote
          </Menu.Item>
          <Menu.Item
            leftSection={<IconCode size={16} />}
            rightSection={check(active.codeBlock)}
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          >
            Code block
          </Menu.Item>
          <Menu.Item
            leftSection={<IconSubscript size={16} />}
            rightSection={check(active.subscript)}
            onClick={() => editor.chain().focus().unsetSuperscript().toggleSubscript().run()}
          >
            Subscript
          </Menu.Item>
          <Menu.Item
            leftSection={<IconSuperscript size={16} />}
            rightSection={check(active.superscript)}
            onClick={() => editor.chain().focus().unsetSubscript().toggleSuperscript().run()}
          >
            Superscript
          </Menu.Item>
          <Menu.Item
            leftSection={<IconLineDashed size={16} />}
            onClick={() => editor.chain().focus().setHorizontalRule().run()}
          >
            Horizontal line
          </Menu.Item>
          <Menu.Divider />
          <Menu.Item leftSection={<IconSearch size={16} />} rightSection="Ctrl+F" onClick={onFind}>
            Find and replace
          </Menu.Item>
          <Menu.Item leftSection={<IconSourceCode size={16} />} onClick={source.open}>
            Edit HTML
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      {sourceOpened ? <SourceModal editor={editor} onClose={source.close} /> : null}
    </>
  );
}

/** Row and column tools, shown while the cursor is in a table. */
function TableTools({ editor }: { editor: Editor }) {
  const inTable = useEditorState({ editor, selector: ({ editor: e }) => e.isActive('table') });
  if (!inTable) return null;
  return (
    <RichTextEditor.ControlsGroup>
      <RichTextEditor.TableRowBefore />
      <RichTextEditor.TableRowAfter />
      <RichTextEditor.TableRowDelete />
      <RichTextEditor.TableColumnBefore />
      <RichTextEditor.TableColumnAfter />
      <RichTextEditor.TableColumnDelete />
      <RichTextEditor.TableMergeCells />
      <RichTextEditor.TableSplitCell />
      <RichTextEditor.TableToggleHeaderRow />
      <RichTextEditor.TableDelete />
    </RichTextEditor.ControlsGroup>
  );
}

/** The formatting toolbar. `compact` leaves out what a signature doesn't need. */
export function EditorToolbar({
  editor,
  compact,
  onFind,
}: {
  editor: Editor;
  compact: boolean;
  onFind: () => void;
}) {
  return (
    <RichTextEditor.Toolbar sticky={!compact}>
      <RichTextEditor.ControlsGroup>
        <RichTextEditor.Undo />
        <RichTextEditor.Redo />
      </RichTextEditor.ControlsGroup>
      <RichTextEditor.ControlsGroup>
        {!compact ? <StyleMenu editor={editor} /> : null}
        <FontMenu editor={editor} />
        <SizeMenu editor={editor} />
      </RichTextEditor.ControlsGroup>
      <RichTextEditor.ControlsGroup>
        <RichTextEditor.Bold />
        <RichTextEditor.Italic />
        <RichTextEditor.Underline />
        <RichTextEditor.Strikethrough />
        <RichTextEditor.ColorPicker colors={TEXT_COLORS} popoverProps={POPUP} />
        <HighlightPicker editor={editor} />
        <RichTextEditor.ClearFormatting />
      </RichTextEditor.ControlsGroup>
      <RichTextEditor.ControlsGroup>
        <AlignMenu editor={editor} />
        {!compact ? (
          <>
            <RichTextEditor.BulletList />
            <RichTextEditor.OrderedList />
            <RichTextEditor.Control
              aria-label="Decrease indent"
              title="Decrease indent (Ctrl+[)"
              onClick={() => editor.chain().focus().outdent().run()}
            >
              <IconIndentDecrease size={16} />
            </RichTextEditor.Control>
            <RichTextEditor.Control
              aria-label="Increase indent"
              title="Increase indent (Ctrl+])"
              onClick={() => editor.chain().focus().indent().run()}
            >
              <IconIndentIncrease size={16} />
            </RichTextEditor.Control>
          </>
        ) : null}
      </RichTextEditor.ControlsGroup>
      <RichTextEditor.ControlsGroup>
        <RichTextEditor.Link popoverProps={POPUP} />
        <RichTextEditor.Unlink />
        <RichTextEditor.ImageUpload />
        {!compact ? (
          <>
            <RichTextEditor.TableInsert popoverProps={POPUP} withHeaderRow={false} />
            <SymbolPicker editor={editor} />
            <MoreMenu editor={editor} onFind={onFind} />
          </>
        ) : null}
      </RichTextEditor.ControlsGroup>
      {!compact ? <TableTools editor={editor} /> : null}
    </RichTextEditor.Toolbar>
  );
}
