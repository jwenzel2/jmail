import type { MailAddress, UserPrefs } from '@jmail/shared';

/** "Alice <alice@x.com>" → display name when present, else the address. */
export function formatAddress(addr: MailAddress): string {
  return addr.name && addr.name.length > 0 ? addr.name : addr.address;
}

export function formatAddressList(addrs: MailAddress[]): string {
  return addrs.map(formatAddress).join(', ');
}

export function formatAddressFull(addr: MailAddress): string {
  return addr.name ? `${addr.name} <${addr.address}>` : addr.address;
}

/** The appearance prefs that affect how dates and times are rendered. */
export type DateDisplayPrefs = Pick<UserPrefs['appearance'], 'timeFormat' | 'dateFormat'>;

const DEFAULT_DISPLAY: DateDisplayPrefs = { timeFormat: '12h', dateFormat: 'locale' };

const pad = (n: number) => String(n).padStart(2, '0');

function hour12(prefs: DateDisplayPrefs): boolean | undefined {
  return prefs.timeFormat === 'auto' ? undefined : prefs.timeFormat === '12h';
}

/** Time of day, honoring the 12h/24h preference. */
export function formatTime(d: Date, prefs: DateDisplayPrefs = DEFAULT_DISPLAY): string {
  return d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: hour12(prefs),
  });
}

/** Numeric date in the preferred order (or the locale's long-ish form). */
export function formatDate(
  d: Date,
  prefs: DateDisplayPrefs = DEFAULT_DISPLAY,
  { withYear = true }: { withYear?: boolean } = {},
): string {
  const y = d.getFullYear();
  const m = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  switch (prefs.dateFormat) {
    case 'iso':
      return withYear ? `${y}-${m}-${day}` : `${m}-${day}`;
    case 'dmy':
      return withYear ? `${day}/${m}/${y}` : `${day}/${m}`;
    case 'mdy':
      return withYear ? `${m}/${day}/${y}` : `${m}/${day}`;
    default:
      return d.toLocaleDateString(
        undefined,
        withYear
          ? { year: 'numeric', month: 'short', day: 'numeric' }
          : { month: 'short', day: 'numeric' },
      );
  }
}

/**
 * Compact date for the message list: the time today, the weekday for the six
 * days before, then month and day, with the year once it's a year or more old.
 */
export function formatListDate(
  iso: string,
  prefs: DateDisplayPrefs = DEFAULT_DISPLAY,
  now: Date = new Date(),
): string {
  const d = new Date(iso);
  const day = (value: Date, years = 0) =>
    new Date(value.getFullYear() - years, value.getMonth(), value.getDate()).getTime();
  const age = Math.round((day(now) - day(d)) / 86_400_000);
  if (age === 0) return formatTime(d, prefs);
  if (age > 0 && age < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return formatDate(d, prefs, { withYear: day(d) <= day(now, 1) });
}

export function formatFullDate(iso: string, prefs: DateDisplayPrefs = DEFAULT_DISPLAY): string {
  const d = new Date(iso);
  if (prefs.dateFormat === 'locale' && prefs.timeFormat === 'auto') return d.toLocaleString();
  const weekday = d.toLocaleDateString(undefined, { weekday: 'short' });
  return `${weekday} ${formatDate(d, prefs)} ${formatTime(d, prefs)}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
