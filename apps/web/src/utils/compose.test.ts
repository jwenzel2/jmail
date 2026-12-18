import { DEFAULT_USER_PREFS } from '@jmail/shared';
import { describe, expect, it } from 'vitest';
import { newMessageBody, respondBody, signatureBlock } from './compose';

const compose = (over: Partial<typeof DEFAULT_USER_PREFS.compose>) => ({
  ...DEFAULT_USER_PREFS.compose,
  ...over,
});

describe('compose bodies', () => {
  it('uses the "-- " separator and trims trailing whitespace', () => {
    expect(signatureBlock('Jo\nACME  \n')).toBe('-- \nJo\nACME');
    expect(signatureBlock('   ')).toBe('');
  });

  it('puts the signature under blank lines in a new message', () => {
    expect(newMessageBody(compose({ signature: 'Jo' }))).toBe('\n\n-- \nJo');
    expect(newMessageBody(compose({}))).toBe('');
  });

  it('places the reply above the quote with the signature between', () => {
    expect(respondBody('> hi', compose({ signature: 'Jo' }))).toBe('\n\n-- \nJo\n\n> hi');
  });

  it('places the reply below the quote when configured', () => {
    expect(respondBody('> hi', compose({ signature: 'Jo', replyPosition: 'below' }))).toBe(
      '> hi\n\n\n\n-- \nJo',
    );
  });

  it('omits the signature on replies and forwards when disabled', () => {
    const c = compose({ signature: 'Jo', signatureOnReply: false });
    expect(respondBody('> hi', c)).toBe('\n\n> hi');
  });
});
