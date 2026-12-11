import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Container,
  Group,
  Loader,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { getRspamdStatus } from '../../api/admin';

function Stat({ label, value }: { label: string; value: number | null }) {
  return (
    <Card withBorder padding="sm">
      <Text size="xs" c="dimmed" tt="uppercase">
        {label}
      </Text>
      <Text size="xl" fw={700}>
        {value === null ? '—' : value.toLocaleString()}
      </Text>
    </Card>
  );
}

export function AdminSpamPage() {
  const status = useQuery({
    queryKey: ['rspamdStatus'],
    queryFn: getRspamdStatus,
    retry: false,
  });
  const data = status.data;

  return (
    <Container py="lg" size="lg">
      <Stack>
        <Group justify="space-between">
          <Title order={3}>Spam filter (Rspamd)</Title>
          <Group gap="xs">
            {status.isLoading ? (
              <Loader size="xs" />
            ) : !data?.configured ? (
              <Badge color="yellow">not configured</Badge>
            ) : data.reachable ? (
              <Badge color="green">online{data.version ? ` · ${data.version}` : ''}</Badge>
            ) : (
              <Badge color="red">unreachable</Badge>
            )}
            <Button
              size="compact-xs"
              variant="default"
              onClick={() => void status.refetch()}
              loading={status.isFetching}
            >
              Refresh
            </Button>
          </Group>
        </Group>

        <Text size="sm" c="dimmed">
          When a user reports a message as spam it is moved to Junk and submitted to the Rspamd
          controller&apos;s <Code>/learnspam</Code> endpoint. &quot;Not spam&quot; moves it back to
          the Inbox and submits it to <Code>/learnham</Code>. Rules and thresholds are managed in
          Rspamd itself.
        </Text>

        {status.isError ? (
          <Alert color="red" title="Status unavailable">
            Could not load Rspamd status from the jmail API.
          </Alert>
        ) : data && !data.configured ? (
          <Alert color="yellow" title="Rspamd is not configured">
            Set <Code>RSPAMD_CONTROLLER_URL</Code> (and <Code>RSPAMD_PASSWORD</Code>) in the API
            environment. Until then, spam reports only move messages and do not train the filter.
          </Alert>
        ) : data && !data.reachable ? (
          <Alert color="red" title="Rspamd controller unreachable">
            {data.error ?? 'No response from the controller.'}
          </Alert>
        ) : null}

        {data?.reachable ? (
          <SimpleGrid cols={{ base: 2, sm: 4 }}>
            <Stat label="Scanned" value={data.scanned} />
            <Stat label="Learned" value={data.learned} />
            <Stat label="Bayes spam" value={data.learnedSpam} />
            <Stat label="Bayes ham" value={data.learnedHam} />
          </SimpleGrid>
        ) : null}
      </Stack>
    </Container>
  );
}
