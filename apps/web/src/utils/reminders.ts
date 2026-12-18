/** "15 minutes before", "1 hour before", "At start of event", … */
export function reminderLabel(minutes: number): string {
  if (minutes === 0) return 'At start of event';
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'} before`;
  if (minutes % 10080 === 0) return unit(minutes / 10080, 'week');
  if (minutes % 1440 === 0) return unit(minutes / 1440, 'day');
  if (minutes % 60 === 0) return unit(minutes / 60, 'hour');
  return unit(minutes, 'minute');
}
