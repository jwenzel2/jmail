import {
  MAIL_PAGE_SIZE_OPTIONS,
  MAX_DICTIONARY_WORD_LENGTH,
  MAX_DICTIONARY_WORDS,
  type MessageListSort,
  type UserPrefs,
  type UserPrefsPatch,
} from '@jmail/shared';
import {
  Card,
  Container,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Tabs,
  TagsInput,
  Text,
  TextInput,
  Textarea,
  Title,
} from '@mantine/core';
import { useDebouncedCallback } from '@mantine/hooks';
import { IconAt, IconBell, IconLock, IconMail, IconPalette, IconPencil } from '@tabler/icons-react';
import { useEffect, useState, type ReactNode } from 'react';
import { SignatureEditor } from '../components/compose/SignatureEditor';
import { AliasSettings } from '../components/settings/AliasSettings';
import { NotificationSettings } from '../components/settings/NotificationSettings';
import { PgpSettings } from '../components/settings/PgpSettings';
import { useMyAliases } from '../hooks/useAliases';
import { usePrefs, usePrefsLoaded, useUpdatePrefs } from '../hooks/usePrefs';
import { formatDate, formatTime } from '../utils/format';

type Appearance = UserPrefs['appearance'];

const SORT_OPTIONS: { value: MessageListSort; label: string }[] = [
  { value: 'dateDesc', label: 'Newest first' },
  { value: 'dateAsc', label: 'Oldest first' },
  { value: 'fromAsc', label: 'Sender (A–Z)' },
  { value: 'subjectAsc', label: 'Subject (A–Z)' },
  { value: 'sizeDesc', label: 'Largest first' },
];

const MARK_READ_OPTIONS = [
  { value: '0', label: 'Immediately' },
  { value: '3', label: 'After 3 seconds' },
  { value: '5', label: 'After 5 seconds' },
  { value: '10', label: 'After 10 seconds' },
  { value: '-1', label: 'Never (mark manually)' },
];

const WEEK_START_OPTIONS = [
  { value: '0', label: 'Sunday' },
  { value: '1', label: 'Monday' },
  { value: '6', label: 'Saturday' },
];

/** A titled group of settings. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card withBorder>
      <Stack gap="sm">
        <Text fw={600}>{title}</Text>
        {children}
      </Stack>
    </Card>
  );
}

/** Text field that saves after typing pauses (and on blur), not per keystroke. */
function DebouncedText({
  value,
  onSave,
  multiline = false,
  ...props
}: {
  value: string;
  onSave: (value: string) => void;
  multiline?: boolean;
  label: string;
  description?: string;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = useDebouncedCallback(onSave, 600);
  const change = (next: string) => {
    setDraft(next);
    save(next);
  };
  const flush = () => {
    if (draft !== value) onSave(draft);
  };
  return multiline ? (
    <Textarea
      {...props}
      autosize
      minRows={4}
      maxRows={12}
      value={draft}
      onChange={(e) => change(e.currentTarget.value)}
      onBlur={flush}
    />
  ) : (
    <TextInput
      {...props}
      value={draft}
      onChange={(e) => change(e.currentTarget.value)}
      onBlur={flush}
    />
  );
}

function GeneralSettings({
  prefs,
  update,
}: {
  prefs: UserPrefs;
  update: (patch: UserPrefsPatch) => void;
}) {
  const a = prefs.appearance;
  const set = (patch: Partial<Appearance>) => update({ appearance: patch });
  const sample = new Date(new Date().getFullYear(), 11, 31, 15, 45);
  return (
    <Stack>
      <Section title="Appearance">
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Theme
          </Text>
          <SegmentedControl
            w="fit-content"
            value={a.colorScheme}
            onChange={(v) => set({ colorScheme: v as Appearance['colorScheme'] })}
            data={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
              { value: 'auto', label: 'System' },
            ]}
          />
        </Stack>
      </Section>
      <Section title="Date and time">
        <Select
          label="Time format"
          w={260}
          allowDeselect={false}
          value={a.timeFormat}
          onChange={(v) => v && set({ timeFormat: v as Appearance['timeFormat'] })}
          data={[
            { value: 'auto', label: `Browser default (${formatTime(sample)})` },
            { value: '12h', label: `12-hour (${formatTime(sample, { ...a, timeFormat: '12h' })})` },
            { value: '24h', label: `24-hour (${formatTime(sample, { ...a, timeFormat: '24h' })})` },
          ]}
        />
        <Select
          label="Date format"
          w={260}
          allowDeselect={false}
          value={a.dateFormat}
          onChange={(v) => v && set({ dateFormat: v as Appearance['dateFormat'] })}
          data={(['locale', 'iso', 'dmy', 'mdy'] as const).map((value) => ({
            value,
            label: `${{ locale: 'Browser default', iso: 'ISO', dmy: 'Day/Month/Year', mdy: 'Month/Day/Year' }[value]} (${formatDate(sample, { ...a, dateFormat: value })})`,
          }))}
        />
        <Select
          label="Week starts on"
          description="Used by the calendar."
          w={260}
          allowDeselect={false}
          value={String(a.weekStart)}
          onChange={(v) => v && set({ weekStart: Number(v) as Appearance['weekStart'] })}
          data={WEEK_START_OPTIONS}
        />
      </Section>
    </Stack>
  );
}

function MailSettings({
  prefs,
  update,
}: {
  prefs: UserPrefs;
  update: (patch: UserPrefsPatch) => void;
}) {
  const { reading, mailbox } = prefs;
  return (
    <Stack>
      <Section title="Reading">
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Reading pane
          </Text>
          <SegmentedControl
            w="fit-content"
            value={reading.readingPane}
            onChange={(v) => update({ reading: { readingPane: v as 'right' | 'off' } })}
            data={[
              { value: 'right', label: 'Beside the list' },
              { value: 'off', label: 'Off (open full width)' },
            ]}
          />
        </Stack>
        <Select
          label="Mark messages as read"
          w={260}
          allowDeselect={false}
          value={String(reading.markReadDelaySec)}
          onChange={(v) => v && update({ reading: { markReadDelaySec: Number(v) } })}
          data={MARK_READ_OPTIONS}
        />
        <Switch
          label="Load remote images automatically"
          description="Remote images can reveal to the sender that and when you read a message. When off, you can load them per message."
          checked={reading.remoteImages === 'always'}
          onChange={(e) =>
            update({ reading: { remoteImages: e.currentTarget.checked ? 'always' : 'block' } })
          }
        />
      </Section>
      <Section title="Mailbox">
        <Select
          label="Messages per page"
          w={260}
          allowDeselect={false}
          value={String(mailbox.pageSize)}
          onChange={(v) => v && update({ mailbox: { pageSize: Number(v) } })}
          data={MAIL_PAGE_SIZE_OPTIONS.map((n) => ({ value: String(n), label: `${n} messages` }))}
        />
        <Select
          label="Default sort order"
          w={260}
          allowDeselect={false}
          value={mailbox.defaultSort}
          onChange={(v) => v && update({ mailbox: { defaultSort: v as MessageListSort } })}
          data={SORT_OPTIONS}
        />
        <Switch
          label="Group messages into conversations"
          description="Replies are listed together with the message they answer. Applies when sorting by date."
          checked={mailbox.conversations}
          onChange={(e) => update({ mailbox: { conversations: e.currentTarget.checked } })}
        />
        <Switch
          label="Confirm before deleting messages"
          checked={mailbox.confirmDelete}
          onChange={(e) => update({ mailbox: { confirmDelete: e.currentTarget.checked } })}
        />
        <Switch
          label="Empty Trash when signing out"
          description="Messages in Trash are deleted permanently when you sign out."
          checked={mailbox.emptyTrashOnLogout}
          onChange={(e) => update({ mailbox: { emptyTrashOnLogout: e.currentTarget.checked } })}
        />
      </Section>
    </Stack>
  );
}

function ComposeSettings({
  prefs,
  update,
}: {
  prefs: UserPrefs;
  update: (patch: UserPrefsPatch) => void;
}) {
  const c = prefs.compose;
  return (
    <Stack>
      <Section title="Identity">
        <DebouncedText
          label="Display name"
          description="Shown to recipients as the sender name. Leave empty to use your account name."
          value={c.displayName}
          onSave={(displayName) => update({ compose: { displayName } })}
        />
        <SignatureEditor
          signature={c.signature}
          signatureHtml={c.signatureHtml}
          onSave={(value) => update({ compose: value })}
        />
        <Switch
          label="Add signature to replies and forwards"
          checked={c.signatureOnReply}
          onChange={(e) => update({ compose: { signatureOnReply: e.currentTarget.checked } })}
        />
      </Section>
      <Section title="Writing">
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Compose messages in
          </Text>
          <SegmentedControl
            w="fit-content"
            value={c.format}
            onChange={(v) => update({ compose: { format: v as 'html' | 'text' } })}
            data={[
              { value: 'html', label: 'Formatted text' },
              { value: 'text', label: 'Plain text' },
            ]}
          />
        </Stack>
        <Select
          label="Undo send"
          description="How long you can take back a message after pressing Send."
          w={260}
          allowDeselect={false}
          value={String(c.undoSendSeconds)}
          onChange={(v) =>
            v && update({ compose: { undoSendSeconds: Number(v) as 0 | 5 | 10 | 20 | 30 } })
          }
          data={[
            { value: '0', label: 'Off (send immediately)' },
            { value: '5', label: '5 seconds' },
            { value: '10', label: '10 seconds' },
            { value: '20', label: '20 seconds' },
            { value: '30', label: '30 seconds' },
          ]}
        />
      </Section>
      <Section title="Spelling">
        <Select
          label="Check spelling"
          description="The built-in dictionaries work in formatted messages. Subjects, plain text and other languages use your browser's checker."
          allowDeselect={false}
          value={c.spellcheck}
          onChange={(v) =>
            v && update({ compose: { spellcheck: v as UserPrefs['compose']['spellcheck'] } })
          }
          data={[
            { value: 'auto', label: 'Automatic (match my browser)' },
            { value: 'en-US', label: 'English (US)' },
            { value: 'en-GB', label: 'English (UK)' },
            { value: 'browser', label: "My browser's checker" },
            { value: 'off', label: 'Off' },
          ]}
        />
        <TagsInput
          label="Personal dictionary"
          description="Words that are never marked as misspelled. Right-click a marked word in a message to add it."
          placeholder="Add a word"
          maxLength={MAX_DICTIONARY_WORD_LENGTH}
          maxTags={MAX_DICTIONARY_WORDS}
          clearable
          value={c.dictionary}
          onChange={(dictionary) => update({ compose: { dictionary } })}
        />
      </Section>
      <Section title="Replying">
        <Stack gap={4}>
          <Text size="sm" fw={500}>
            Start my reply
          </Text>
          <SegmentedControl
            w="fit-content"
            value={c.replyPosition}
            onChange={(v) => update({ compose: { replyPosition: v as 'above' | 'below' } })}
            data={[
              { value: 'above', label: 'Above the quote' },
              { value: 'below', label: 'Below the quote' },
            ]}
          />
        </Stack>
      </Section>
    </Stack>
  );
}

export function SettingsPage() {
  const prefs = usePrefs();
  const loaded = usePrefsLoaded();
  const update = useUpdatePrefs();
  const aliases = useMyAliases().data;

  return (
    <Container py="lg" size="sm">
      <Stack>
        <Title order={3}>Settings</Title>
        <Tabs defaultValue="general" keepMounted={false}>
          <Tabs.List mb="md">
            <Tabs.Tab value="general" leftSection={<IconPalette size={16} />}>
              General
            </Tabs.Tab>
            <Tabs.Tab value="mail" leftSection={<IconMail size={16} />}>
              Mail
            </Tabs.Tab>
            <Tabs.Tab value="compose" leftSection={<IconPencil size={16} />}>
              Compose
            </Tabs.Tab>
            <Tabs.Tab value="encryption" leftSection={<IconLock size={16} />}>
              Encryption
            </Tabs.Tab>
            <Tabs.Tab value="notifications" leftSection={<IconBell size={16} />}>
              Notifications
            </Tabs.Tab>
            {aliases?.available ? (
              <Tabs.Tab value="aliases" leftSection={<IconAt size={16} />}>
                Aliases
              </Tabs.Tab>
            ) : null}
          </Tabs.List>
          {loaded ? (
            <>
              <Tabs.Panel value="general">
                <GeneralSettings prefs={prefs} update={update} />
              </Tabs.Panel>
              <Tabs.Panel value="mail">
                <MailSettings prefs={prefs} update={update} />
              </Tabs.Panel>
              <Tabs.Panel value="compose">
                <ComposeSettings prefs={prefs} update={update} />
              </Tabs.Panel>
              <Tabs.Panel value="encryption">
                <PgpSettings prefs={prefs} update={update} />
              </Tabs.Panel>
              <Tabs.Panel value="notifications">
                <NotificationSettings prefs={prefs} update={update} />
              </Tabs.Panel>
              {aliases?.available ? (
                <Tabs.Panel value="aliases">
                  <AliasSettings data={aliases} />
                </Tabs.Panel>
              ) : null}
            </>
          ) : (
            <Text c="dimmed">Loading your settings…</Text>
          )}
        </Tabs>
      </Stack>
    </Container>
  );
}
