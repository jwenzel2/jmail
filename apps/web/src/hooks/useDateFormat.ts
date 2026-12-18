import { useMemo } from 'react';
import {
  formatDate,
  formatFullDate,
  formatListDate,
  formatTime,
  type DateDisplayPrefs,
} from '../utils/format';
import { usePrefs } from './usePrefs';

/** Date/time formatters bound to the user's appearance preferences. */
export function useDateFormat() {
  const { timeFormat, dateFormat } = usePrefs().appearance;
  return useMemo(() => {
    const prefs: DateDisplayPrefs = { timeFormat, dateFormat };
    return {
      prefs,
      time: (d: Date) => formatTime(d, prefs),
      date: (d: Date, withYear = true) => formatDate(d, prefs, { withYear }),
      list: (iso: string) => formatListDate(iso, prefs),
      full: (iso: string) => formatFullDate(iso, prefs),
    };
  }, [timeFormat, dateFormat]);
}
