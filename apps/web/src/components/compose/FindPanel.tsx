import { ActionIcon, Button, Checkbox, Group, Text, TextInput, Tooltip } from '@mantine/core';
import { IconChevronDown, IconChevronUp, IconX } from '@tabler/icons-react';
import { useEditorState, type Editor } from '@tiptap/react';
import { useEffect, useState } from 'react';
import { findState, replaceAll, replaceCurrent, setFindQuery, stepFind } from './findExtension';

/** Find and replace in the message, below the toolbar. */
export function FindPanel({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const [text, setText] = useState(() => {
    const { from, to } = editor.state.selection;
    const selected = editor.state.doc.textBetween(from, to, '\n');
    return selected.includes('\n') ? '' : selected;
  });
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const { count, current } = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const state = findState(e.view);
      return { count: state.matches.length, current: state.current };
    },
  });

  useEffect(() => {
    setFindQuery(editor.view, { text, matchCase });
  }, [editor, text, matchCase]);
  // Remove the highlights with the panel.
  useEffect(
    () => () => {
      if (!editor.isDestroyed) setFindQuery(editor.view, { text: '', matchCase: false });
    },
    [editor],
  );

  const close = () => {
    onClose();
    editor.commands.focus();
  };

  return (
    <Group
      gap="xs"
      p="xs"
      role="search"
      style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        // Escape would also leave full screen.
        e.stopPropagation();
        close();
      }}
    >
      <TextInput
        size="xs"
        w={160}
        aria-label="Find"
        placeholder="Find"
        autoFocus
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
          e.preventDefault();
          stepFind(editor.view, e.shiftKey ? -1 : 1);
        }}
      />
      <Text size="xs" c="dimmed" miw={48} aria-live="polite">
        {text ? (count ? `${current + 1} of ${count}` : 'No results') : ''}
      </Text>
      <Tooltip label="Previous (Shift+Enter)">
        <ActionIcon
          size="sm"
          variant="subtle"
          color="gray"
          aria-label="Previous match"
          disabled={!count}
          onClick={() => stepFind(editor.view, -1)}
        >
          <IconChevronUp size={16} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label="Next (Enter)">
        <ActionIcon
          size="sm"
          variant="subtle"
          color="gray"
          aria-label="Next match"
          disabled={!count}
          onClick={() => stepFind(editor.view, 1)}
        >
          <IconChevronDown size={16} />
        </ActionIcon>
      </Tooltip>
      <Checkbox
        size="xs"
        label="Match case"
        checked={matchCase}
        onChange={(e) => setMatchCase(e.currentTarget.checked)}
      />
      <TextInput
        size="xs"
        w={160}
        aria-label="Replace with"
        placeholder="Replace with"
        value={replacement}
        onChange={(e) => setReplacement(e.currentTarget.value)}
      />
      <Button
        size="compact-xs"
        variant="default"
        disabled={!count}
        onClick={() => replaceCurrent(editor.view, replacement)}
      >
        Replace
      </Button>
      <Button
        size="compact-xs"
        variant="default"
        disabled={!count}
        onClick={() => replaceAll(editor.view, replacement)}
      >
        Replace all
      </Button>
      <ActionIcon
        size="sm"
        variant="subtle"
        color="gray"
        aria-label="Close find and replace"
        ml="auto"
        onClick={close}
      >
        <IconX size={14} />
      </ActionIcon>
    </Group>
  );
}
