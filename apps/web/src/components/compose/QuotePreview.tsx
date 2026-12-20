import { ActionIcon, Box, Button, Group, Paper, Tooltip } from '@mantine/core';
import { IconDots, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { usePrefs } from '../../hooks/usePrefs';
import type { ComposeFormat, QuotedOriginal } from '../../utils/compose';
import { buildSrcDoc } from '../../utils/messageFrame';

const MAX_HEIGHT = 420;

/**
 * The quoted original of a reply or forward, shown collapsed like other
 * clients do. It is sent unchanged; the user can remove it, not edit it.
 */
export function QuotePreview({
  quote,
  format,
  forward,
  onRemove,
}: {
  quote: QuotedOriginal;
  format: ComposeFormat;
  forward: boolean;
  onRemove: () => void;
}) {
  // Forwards start expanded: the forwarded message is the point of them.
  const [open, setOpen] = useState(forward);
  const [height, setHeight] = useState(160);
  const allowImages = usePrefs().reading.remoteImages === 'always';
  const label = forward ? 'forwarded message' : 'quoted text';

  return (
    <Box>
      <Group gap="xs">
        <Tooltip label={open ? `Hide ${label}` : `Show ${label}`}>
          <Button
            size="compact-xs"
            variant="default"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <IconDots size={16} />
          </Button>
        </Tooltip>
        <Tooltip label={`Remove ${label}`}>
          <ActionIcon size="sm" variant="subtle" color="gray" onClick={onRemove}>
            <IconX size={14} />
          </ActionIcon>
        </Tooltip>
      </Group>
      {open ? (
        <Paper withBorder mt="xs" p={format === 'text' ? 'sm' : 0} radius="sm">
          {format === 'text' ? (
            <Box
              component="pre"
              m={0}
              style={{
                whiteSpace: 'pre-wrap',
                fontFamily: 'inherit',
                fontSize: 'var(--mantine-font-size-sm)',
                maxHeight: MAX_HEIGHT,
                overflowY: 'auto',
              }}
            >
              {quote.text}
            </Box>
          ) : (
            <iframe
              title={label}
              srcDoc={buildSrcDoc(quote.html, allowImages)}
              // allow-same-origin (without scripts) only so we can size the frame to its content.
              sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
              style={{ width: '100%', height, border: 'none', display: 'block' }}
              onLoad={(e) => {
                const doc = e.currentTarget.contentDocument;
                if (doc) setHeight(Math.min(MAX_HEIGHT, doc.documentElement.scrollHeight + 4));
              }}
            />
          )}
        </Paper>
      ) : null}
    </Box>
  );
}
