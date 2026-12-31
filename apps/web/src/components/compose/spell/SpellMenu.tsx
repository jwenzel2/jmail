import { Loader, Menu, Text } from '@mantine/core';
import { IconBookmarkPlus, IconEyeOff } from '@tabler/icons-react';
import type { Editor } from '@tiptap/react';
import { useEffect, useState } from 'react';
import type { SpellLanguage } from '../../../utils/spelling';
import { getSpellChecker } from './spellChecker';
import type { SpellTarget } from './spellcheckExtension';

/** Suggestions for a misspelled word, opened by right-clicking it. */
export function SpellMenu({
  editor,
  language,
  onLearn,
  onIgnore,
}: {
  editor: Editor;
  language: SpellLanguage;
  /** Add to the personal dictionary. */
  onLearn: (word: string) => void;
  /** Stop flagging until the page is reloaded. */
  onIgnore: (word: string) => void;
}) {
  const [target, setTarget] = useState<SpellTarget | null>(null);
  const [suggestions, setSuggestions] = useState<string[] | null>(null);

  useEffect(() => {
    const open = (next: SpellTarget) => {
      setSuggestions(null);
      setTarget(next);
    };
    editor.on('spellMenu', open);
    return () => {
      editor.off('spellMenu', open);
    };
  }, [editor]);

  useEffect(() => {
    if (!target) return;
    let stale = false;
    getSpellChecker(language)
      .suggest(target.word)
      .catch(() => [])
      .then((found) => {
        if (!stale) setSuggestions(found);
      });
    return () => {
      stale = true;
    };
  }, [target, language]);

  if (!target) return null;

  const replaceWith = (text: string) => {
    const { from, to, word } = target;
    // Leave the text alone if it changed while the menu was open.
    if (editor.state.doc.textBetween(from, Math.min(to, editor.state.doc.content.size)) !== word) {
      return;
    }
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.insertText(text, from, to);
        return true;
      })
      .run();
  };

  return (
    <Menu
      // A new word gets a new menu, positioned from scratch.
      key={`${target.from}-${target.x}-${target.y}`}
      opened
      onClose={() => setTarget(null)}
      position="bottom-start"
      withinPortal
      zIndex={400}
      shadow="md"
      returnFocus={false}
    >
      <Menu.Target>
        <span
          aria-hidden
          style={{ position: 'fixed', left: target.x, top: target.y, width: 1, height: 1 }}
        />
      </Menu.Target>
      <Menu.Dropdown aria-label={`Spelling of ${target.word}`}>
        {suggestions === null ? (
          <Menu.Item disabled leftSection={<Loader size="xs" />}>
            Finding suggestions…
          </Menu.Item>
        ) : suggestions.length === 0 ? (
          <Menu.Item disabled>No suggestions</Menu.Item>
        ) : (
          suggestions.map((suggestion) => (
            <Menu.Item key={suggestion} onClick={() => replaceWith(suggestion)}>
              <Text size="sm" fw={600}>
                {suggestion}
              </Text>
            </Menu.Item>
          ))
        )}
        <Menu.Divider />
        <Menu.Item
          leftSection={<IconBookmarkPlus size={16} />}
          onClick={() => onLearn(target.word)}
        >
          Add to dictionary
        </Menu.Item>
        <Menu.Item leftSection={<IconEyeOff size={16} />} onClick={() => onIgnore(target.word)}>
          Ignore
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
