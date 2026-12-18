import { AreaChart } from '@mantine/charts';
import '@mantine/charts/styles.css';
import {
  RSPAMD_ACTIONS,
  type RspamdAction,
  type RspamdGraphType,
  type RspamdHistoryRow,
  type RspamdStatus,
} from '@jmail/shared';
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Code,
  Container,
  Group,
  Loader,
  NumberInput,
  ScrollArea,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import {
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
} from '@tabler/icons-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  getRspamdCounters,
  getRspamdHistory,
  getRspamdRejected,
  getRspamdStatus,
  getRspamdThroughput,
} from '../../api/admin';
import { useDateFormat } from '../../hooks/useDateFormat';
import classes from './AdminSpamPage.module.css';

const REFRESH_MS = 30_000;

/**
 * One fixed categorical slot per action, in controller order, so an action
 * keeps its color in every view (chart, breakdown, history). Values live in
 * AdminSpamPage.module.css with separate light/dark steps; the palette was
 * checked for colorblind separation in both modes. Several light steps are
 * below 3:1 on white, so every chart also has labels and a table view.
 */
const ACTION_VAR: Record<RspamdAction, string> = {
  reject: 'var(--spam-series-1)',
  'soft reject': 'var(--spam-series-2)',
  'rewrite subject': 'var(--spam-series-3)',
  'add header': 'var(--spam-series-4)',
  greylist: 'var(--spam-series-5)',
  'no action': 'var(--spam-series-6)',
};

const ACTION_LABEL: Record<RspamdAction, string> = {
  reject: 'Reject',
  'soft reject': 'Soft reject',
  'rewrite subject': 'Rewrite subject',
  'add header': 'Add header',
  greylist: 'Greylist',
  'no action': 'No action',
};

const isAction = (a: string): a is RspamdAction =>
  (RSPAMD_ACTIONS as readonly string[]).includes(a);

const fmt = (n: number | null | undefined, digits = 0) =>
  n === null || n === undefined
    ? '—'
    : n.toLocaleString(undefined, { maximumFractionDigits: digits });

function formatUptime(seconds: number | null): string {
  if (seconds === null) return '—';
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3_600);
  const m = Math.floor((seconds % 3_600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function Swatch({ action }: { action: RspamdAction }) {
  return (
    <Box
      component="span"
      w={10}
      h={10}
      style={{ borderRadius: 2, background: ACTION_VAR[action], flex: 'none' }}
      aria-hidden
    />
  );
}

function ActionLabel({ action }: { action: string }) {
  return (
    <Group gap={6} wrap="nowrap">
      {isAction(action) ? <Swatch action={action} /> : null}
      <Text size="sm">{isAction(action) ? ACTION_LABEL[action] : action}</Text>
    </Group>
  );
}

function StatTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card withBorder padding="sm">
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
        {label}
      </Text>
      <Text size="xl" fw={700}>
        {value}
      </Text>
      {hint ? (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      ) : null}
    </Card>
  );
}

function Panel({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card withBorder className={classes.panel}>
      <Stack gap="sm">
        <Group justify="space-between" wrap="wrap" gap="xs">
          <Text fw={600}>{title}</Text>
          {actions}
        </Group>
        {children}
      </Stack>
    </Card>
  );
}

function Unavailable({ error }: { error: string | null }) {
  return (
    <Text size="sm" c="dimmed">
      Not available{error ? `: ${error}` : '.'}
    </Text>
  );
}

/** Share of scanned messages per action, as labeled horizontal bars. */
function ActionBreakdown({ status }: { status: RspamdStatus }) {
  const actions = status.actions;
  if (!actions)
    return (
      <Text size="sm" c="dimmed">
        No messages scanned yet.
      </Text>
    );
  const total = RSPAMD_ACTIONS.reduce((sum, a) => sum + actions[a], 0);
  const max = Math.max(1, ...RSPAMD_ACTIONS.map((a) => actions[a]));
  return (
    <Stack gap={8}>
      {RSPAMD_ACTIONS.map((action) => {
        const value = actions[action];
        const share = total ? (value / total) * 100 : 0;
        return (
          <Tooltip
            key={action}
            label={`${ACTION_LABEL[action]}: ${fmt(value)} messages (${fmt(share, 1)}%)`}
            position="top-start"
          >
            <div className={classes.barRow}>
              <ActionLabel action={action} />
              <div className={classes.barTrack}>
                {value > 0 ? (
                  <div
                    className={classes.bar}
                    style={{ width: `${(value / max) * 100}%`, background: ACTION_VAR[action] }}
                  />
                ) : null}
              </div>
              <Text size="sm" ta="right" className={classes.barValue}>
                {fmt(value)}
                <Text span size="xs" c="dimmed">
                  {' '}
                  {fmt(share, 1)}%
                </Text>
              </Text>
            </div>
          </Tooltip>
        );
      })}
    </Stack>
  );
}

const GRAPH_TYPES: { value: RspamdGraphType; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
];

function Throughput({ refetchInterval }: { refetchInterval: number | false }) {
  const [type, setType] = useState<RspamdGraphType>('day');
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const format = useDateFormat();
  const graph = useQuery({
    queryKey: ['rspamdGraph', type],
    queryFn: () => getRspamdThroughput(type),
    refetchInterval,
    placeholderData: (prev) => prev,
  });

  const tick = (t: number) =>
    type === 'day' ? format.time(new Date(t)) : format.date(new Date(t), type === 'year');
  const points = graph.data?.points ?? [];
  const hasData = points.some((p) => RSPAMD_ACTIONS.some((a) => (p.rates[a] ?? 0) > 0));
  const data = points.map((p) => ({ t: p.t, ...p.rates }));
  const visible = RSPAMD_ACTIONS.filter((a) => points.some((p) => (p.rates[a] ?? 0) > 0));

  return (
    <Panel
      title="Message rate"
      actions={
        <Group gap="xs">
          <SegmentedControl
            size="xs"
            value={type}
            onChange={(v) => setType(v as RspamdGraphType)}
            data={GRAPH_TYPES}
          />
          <SegmentedControl
            size="xs"
            value={view}
            onChange={(v) => setView(v as 'chart' | 'table')}
            data={[
              { value: 'chart', label: 'Chart' },
              { value: 'table', label: 'Table' },
            ]}
          />
        </Group>
      }
    >
      {graph.isLoading ? (
        <Loader size="sm" />
      ) : !graph.data?.reachable ? (
        <Unavailable error={graph.data?.error ?? null} />
      ) : !hasData ? (
        <Text size="sm" c="dimmed">
          No traffic recorded in this period yet.
        </Text>
      ) : view === 'chart' ? (
        <AreaChart
          h={260}
          data={data}
          dataKey="t"
          type="stacked"
          curveType="linear"
          withDots={false}
          strokeWidth={2}
          fillOpacity={0.55}
          connectNulls={false}
          gridAxis="y"
          unit=" /min"
          valueFormatter={(v) => fmt(v, 2)}
          xAxisProps={{ tickFormatter: tick, minTickGap: 40 }}
          tooltipProps={{
            // Recharts also calls this with no active point (empty label).
            labelFormatter: (label) => {
              const t = Number(label);
              return label !== '' && Number.isFinite(t)
                ? format.full(new Date(t).toISOString())
                : '';
            },
          }}
          series={visible.map((action) => ({
            name: action,
            label: ACTION_LABEL[action],
            color: ACTION_VAR[action],
          }))}
        />
      ) : (
        <ScrollArea h={260}>
          <Table striped stickyHeader fz="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Time</Table.Th>
                {visible.map((a) => (
                  <Table.Th key={a} ta="right">
                    {ACTION_LABEL[a]}
                  </Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {[...points]
                .reverse()
                .filter((p) => visible.some((a) => p.rates[a] !== null))
                .map((p) => (
                  <Table.Tr key={p.t}>
                    <Table.Td>{format.full(new Date(p.t).toISOString())}</Table.Td>
                    {visible.map((a) => (
                      <Table.Td key={a} ta="right">
                        {fmt(p.rates[a], 2)}
                      </Table.Td>
                    ))}
                  </Table.Tr>
                ))}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}
      {hasData && view === 'chart' ? (
        // Own legend: same order and swatches as the Actions panel (the
        // built-in one sorts series by name).
        <Group gap="md" role="list" aria-label="Legend">
          {visible.map((action) => (
            <Group key={action} gap={6} wrap="nowrap" role="listitem">
              <Swatch action={action} />
              <Text size="xs">{ACTION_LABEL[action]}</Text>
            </Group>
          ))}
        </Group>
      ) : null}
      <Text size="xs" c="dimmed">
        Messages per minute by action, averaged by Rspamd over each interval.
      </Text>
    </Panel>
  );
}

function TopSymbols({ refetchInterval }: { refetchInterval: number | false }) {
  const counters = useQuery({
    queryKey: ['rspamdCounters'],
    queryFn: getRspamdCounters,
    refetchInterval,
  });
  const symbols = counters.data?.symbols ?? [];
  const max = Math.max(1, ...symbols.map((s) => s.hits));
  return (
    <Panel title="Top symbols">
      {counters.isLoading ? (
        <Loader size="sm" />
      ) : !counters.data?.reachable ? (
        <Unavailable error={counters.data?.error ?? null} />
      ) : symbols.length === 0 ? (
        <Text size="sm" c="dimmed">
          No symbols have fired yet.
        </Text>
      ) : (
        <ScrollArea h={300}>
          <Table fz="sm" stickyHeader>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Symbol</Table.Th>
                <Table.Th ta="right">Weight</Table.Th>
                <Table.Th ta="right" w="40%">
                  Hits
                </Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {symbols.map((s) => (
                <Table.Tr key={s.symbol}>
                  <Table.Td>
                    <Code>{s.symbol}</Code>
                  </Table.Td>
                  <Table.Td ta="right">{fmt(s.weight, 2)}</Table.Td>
                  <Table.Td>
                    <Group gap={8} wrap="nowrap" justify="flex-end">
                      <div className={classes.barTrack}>
                        <div
                          className={classes.bar}
                          style={{
                            width: `${(s.hits / max) * 100}%`,
                            background: 'var(--spam-sequential)',
                          }}
                        />
                      </div>
                      <Text size="sm" className={classes.barValue} ta="right">
                        {fmt(s.hits)}
                      </Text>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      )}
    </Panel>
  );
}

/** Table of scanned messages, shared by the recent-history and rejected panels. */
function HistoryTable({ rows }: { rows: RspamdHistoryRow[] }) {
  const format = useDateFormat();
  const showSender = rows.some((r) => r.sender || r.subject);
  return (
    <ScrollArea>
      <Table fz="sm" striped highlightOnHover miw={760}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Time</Table.Th>
            <Table.Th>Action</Table.Th>
            <Table.Th ta="right">Score</Table.Th>
            {showSender ? <Table.Th>From / subject</Table.Th> : null}
            <Table.Th>Message-ID / IP</Table.Th>
            <Table.Th>Symbols</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r, i) => (
            <Table.Tr key={`${r.time}-${r.messageId ?? i}`}>
              <Table.Td style={{ whiteSpace: 'nowrap' }}>{format.full(r.time)}</Table.Td>
              <Table.Td>
                <ActionLabel action={r.action} />
              </Table.Td>
              <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
                {fmt(r.score, 2)}
                {r.requiredScore !== null ? (
                  <Text span size="xs" c="dimmed">
                    {' '}
                    / {fmt(r.requiredScore, 1)}
                  </Text>
                ) : null}
              </Table.Td>
              {showSender ? (
                <Table.Td maw={220}>
                  <Text size="sm" truncate>
                    {r.sender ?? '—'}
                  </Text>
                  <Text size="xs" c="dimmed" truncate>
                    {r.subject ?? ''}
                  </Text>
                </Table.Td>
              ) : null}
              <Table.Td maw={220}>
                <Text size="sm" truncate>
                  {r.messageId ?? '—'}
                </Text>
                <Text size="xs" c="dimmed">
                  {r.ip ?? ''}
                </Text>
              </Table.Td>
              <Table.Td maw={260}>
                <Tooltip
                  label={r.symbols.join(', ')}
                  multiline
                  w={320}
                  disabled={r.symbols.length <= 3}
                >
                  <Text size="xs" c="dimmed" lineClamp={2}>
                    {r.symbols.slice(0, 3).join(', ')}
                    {r.symbols.length > 3 ? ` +${r.symbols.length - 3}` : ''}
                  </Text>
                </Tooltip>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </ScrollArea>
  );
}

function RecentHistory({ refetchInterval }: { refetchInterval: number | false }) {
  const history = useQuery({
    queryKey: ['rspamdHistory'],
    queryFn: () => getRspamdHistory(50),
    refetchInterval,
  });
  const rows = history.data?.rows ?? [];
  return (
    <Panel title="Recently scanned">
      {history.isLoading ? (
        <Loader size="sm" />
      ) : !history.data?.reachable ? (
        <Unavailable error={history.data?.error ?? null} />
      ) : rows.length === 0 ? (
        <Text size="sm" c="dimmed">
          No messages scanned yet.
        </Text>
      ) : (
        <HistoryTable rows={rows} />
      )}
    </Panel>
  );
}

/** First / previous / page box / next / last. */
function Pager({
  page,
  pageCount,
  onChange,
  disabled,
}: {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | number>(page);
  useEffect(() => setDraft(page), [page]);
  const go = (p: number) => onChange(Math.min(Math.max(1, Math.round(p)), pageCount));
  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && n >= 1) go(n);
    else setDraft(page);
  };
  const atStart = disabled || page <= 1;
  const atEnd = disabled || page >= pageCount;
  return (
    <Group gap={6} wrap="nowrap" aria-label="Pagination">
      <Tooltip label="First page">
        <ActionIcon
          variant="default"
          onClick={() => go(1)}
          disabled={atStart}
          aria-label="First page"
        >
          <IconChevronsLeft size={16} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label="Previous page">
        <ActionIcon
          variant="default"
          onClick={() => go(page - 1)}
          disabled={atStart}
          aria-label="Previous page"
        >
          <IconChevronLeft size={16} />
        </ActionIcon>
      </Tooltip>
      <NumberInput
        size="xs"
        w={70}
        min={1}
        max={pageCount}
        allowDecimal={false}
        allowNegative={false}
        hideControls
        value={draft}
        onChange={setDraft}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
        disabled={disabled}
        aria-label="Page number"
      />
      <Text size="sm" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
        of {fmt(pageCount)}
      </Text>
      <Tooltip label="Next page">
        <ActionIcon
          variant="default"
          onClick={() => go(page + 1)}
          disabled={atEnd}
          aria-label="Next page"
        >
          <IconChevronRight size={16} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label="Last page">
        <ActionIcon
          variant="default"
          onClick={() => go(pageCount)}
          disabled={atEnd}
          aria-label="Last page"
        >
          <IconChevronsRight size={16} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

const REJECTED_PAGE_SIZE = 50;

function RejectedMessages({ refetchInterval }: { refetchInterval: number | false }) {
  const [page, setPage] = useState(1);
  const rejected = useQuery({
    queryKey: ['rspamdRejected', page],
    queryFn: () => getRspamdRejected(page, REJECTED_PAGE_SIZE),
    refetchInterval,
    placeholderData: (prev) => prev,
  });
  const data = rejected.data;
  // The server clamps an out-of-range page (e.g. after old rejects rotate out).
  useEffect(() => {
    if (data && data.page !== page) setPage(data.page);
  }, [data, page]);
  const rows = data?.rows ?? [];
  const first = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const last = data ? first + rows.length - (rows.length ? 1 : 0) : 0;
  return (
    <Panel
      title="Rejected"
      actions={
        data?.reachable && data.total > 0 ? (
          <Group gap="sm">
            <Text size="xs" c="dimmed">
              {fmt(first)}–{fmt(last)} of {fmt(data.total)}
            </Text>
            <Pager
              page={data.page}
              pageCount={data.pageCount}
              onChange={setPage}
              disabled={rejected.isFetching && rejected.isPlaceholderData}
            />
          </Group>
        ) : null
      }
    >
      {rejected.isLoading ? (
        <Loader size="sm" />
      ) : !data?.reachable ? (
        <Unavailable error={data?.error ?? null} />
      ) : rows.length === 0 ? (
        <Text size="sm" c="dimmed">
          No rejected messages in the scan history.
        </Text>
      ) : (
        <HistoryTable rows={rows} />
      )}
      <Text size="xs" c="dimmed">
        Messages Rspamd rejected, newest first, from the controller&apos;s scan history (which keeps
        a limited number of recent messages).
      </Text>
    </Panel>
  );
}

export function AdminSpamPage() {
  const [autoRefresh, setAutoRefresh] = useState(false);
  const refetchInterval = autoRefresh ? REFRESH_MS : false;
  const status = useQuery({
    queryKey: ['rspamdStatus'],
    queryFn: getRspamdStatus,
    retry: false,
    refetchInterval,
  });
  const data = status.data;
  const spamRate =
    data?.spamCount !== null && data?.spamCount !== undefined && data.scanned
      ? (data.spamCount / data.scanned) * 100
      : null;

  return (
    <Container py="lg" size="xl" className={classes.root}>
      <Stack>
        <Group justify="space-between">
          <Title order={3}>Spam filter (Rspamd)</Title>
          <Group gap="sm">
            {status.isLoading ? (
              <Loader size="xs" />
            ) : !data?.configured ? (
              <Badge color="yellow">not configured</Badge>
            ) : data.reachable ? (
              <Badge color="green">online{data.version ? ` · ${data.version}` : ''}</Badge>
            ) : (
              <Badge color="red">unreachable</Badge>
            )}
            <Switch
              size="xs"
              label="Auto-refresh (30 s)"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.currentTarget.checked)}
            />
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
          Rspamd itself. Statistics are since Rspamd last started.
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
          <>
            <SimpleGrid cols={{ base: 2, sm: 3, lg: 6 }}>
              <StatTile label="Scanned" value={fmt(data.scanned)} />
              <StatTile
                label="Spam rate"
                value={spamRate === null ? '—' : `${fmt(spamRate, 1)}%`}
                hint={`${fmt(data.spamCount)} spam · ${fmt(data.hamCount)} ham`}
              />
              <StatTile label="Learned" value={fmt(data.learned)} />
              <StatTile
                label="Bayes"
                value={`${fmt(data.learnedSpam)} / ${fmt(data.learnedHam)}`}
                hint="spam / ham learned"
              />
              <StatTile
                label="Avg scan time"
                value={data.avgScanTimeMs === null ? '—' : `${fmt(data.avgScanTimeMs, 1)} ms`}
              />
              <StatTile
                label="Uptime"
                value={formatUptime(data.uptime)}
                hint={`${fmt(data.connections)} conn · ${fmt(data.controlConnections)} control`}
              />
            </SimpleGrid>

            <SimpleGrid cols={{ base: 1, md: 3 }}>
              <Panel title="Actions">
                <ActionBreakdown status={data} />
              </Panel>
              <Box className={classes.wide}>
                <Throughput refetchInterval={refetchInterval} />
              </Box>
            </SimpleGrid>

            <SimpleGrid cols={{ base: 1, md: 2 }}>
              <TopSymbols refetchInterval={refetchInterval} />
              <Panel title="Bayes statfiles">
                {data.statfiles.length === 0 ? (
                  <Text size="sm" c="dimmed">
                    No Bayes statistics reported. The classifier may be disabled or not yet
                    configured with a backend.
                  </Text>
                ) : (
                  <Table fz="sm">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>Symbol</Table.Th>
                        <Table.Th>Backend</Table.Th>
                        <Table.Th ta="right">Learned</Table.Th>
                        <Table.Th ta="right">Users</Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {data.statfiles.map((f) => (
                        <Table.Tr key={f.symbol}>
                          <Table.Td>
                            <Code>{f.symbol}</Code>
                          </Table.Td>
                          <Table.Td>{f.type ?? '—'}</Table.Td>
                          <Table.Td ta="right">{fmt(f.learned)}</Table.Td>
                          <Table.Td ta="right">{fmt(f.users)}</Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                )}
              </Panel>
            </SimpleGrid>

            <RejectedMessages refetchInterval={refetchInterval} />

            <RecentHistory refetchInterval={refetchInterval} />
          </>
        ) : null}
      </Stack>
    </Container>
  );
}
