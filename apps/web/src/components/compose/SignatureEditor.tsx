import { Box, Stack, Text } from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import { textToHtml } from '../../utils/compose';
import { htmlToText, isBlankHtml } from '../../utils/composeDom';
import { ComposeEditor, useComposeEditor } from './ComposeEditor';
import './compose.css';

/**
 * Formatted signature editor. Saves the HTML and a plain-text copy, which is
 * used in plain-text messages and by clients that don't show HTML signatures.
 */
export function SignatureEditor({
  signature,
  signatureHtml,
  onSave,
}: {
  signature: string;
  signatureHtml: string;
  onSave: (value: { signature: string; signatureHtml: string }) => void;
}) {
  const save = useDebouncedCallback((html: string) => {
    if (isBlankHtml(html)) onSave({ signature: '', signatureHtml: '' });
    else onSave({ signature: htmlToText(html), signatureHtml: html });
  }, 700);
  // Content is taken once; the editor owns it after that.
  const editor = useComposeEditor({
    content: signatureHtml || (signature ? textToHtml(signature) : ''),
    placeholder: 'Your name, title, phone…',
    onChange: save,
  });

  return (
    <Stack gap={4}>
      <Text size="sm" fw={500}>
        Signature
      </Text>
      <Text size="xs" c="dimmed">
        Added below a &quot;-- &quot; line in new messages. Paste or insert a logo with the image
        button.
      </Text>
      <Box className="jmail-compose-editor">
        <ComposeEditor editor={editor} compact minHeight={100} />
      </Box>
    </Stack>
  );
}
