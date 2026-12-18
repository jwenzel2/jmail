import { describe, expect, it } from 'vitest';
import { reminderLabel } from './reminders';

describe('reminderLabel', () => {
  it('uses the largest whole unit', () => {
    expect(reminderLabel(0)).toBe('At start of event');
    expect(reminderLabel(1)).toBe('1 minute before');
    expect(reminderLabel(15)).toBe('15 minutes before');
    expect(reminderLabel(60)).toBe('1 hour before');
    expect(reminderLabel(90)).toBe('90 minutes before');
    expect(reminderLabel(1440)).toBe('1 day before');
    expect(reminderLabel(10080)).toBe('1 week before');
  });
});
