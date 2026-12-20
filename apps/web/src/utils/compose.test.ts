import { DEFAULT_USER_PREFS, type MessageDetail } from '@jmail/shared';
import { describe, expect, it } from 'vitest';
import {
  assembleHtml,
  assembleText,
  copyableAttachments,
  forwardDraft,
  mentionsAttachment,
  newDraft,
  normalizeRecipient,
  isValidAddress,
  QUOTE_CLASS,
  replyDraft,
  replyRecipients,
  signatureBlock,
  signatureHtml,
  textToHtml,
} from './compose';

const compose = (over: Partial<typeof DEFAULT_USER_PREFS.compose>) => ({
  ...DEFAULT_USER_PREFS.compose,
  ...over,
});

const prefs = (over: Partial<typeof DEFAULT_USER_PREFS.compose> = {}) => ({
  ...DEFAULT_USER_PREFS,
  compose: compose(over),
});

const addr = (address: string, name: string | null = null) => ({ address, name });

const message = (over: Partial<MessageDetail> = {}): MessageDetail => ({
  uid: 7,
  folder: 'INBOX',
  messageId: '<m@x>',
  subject: 'Plans',
  from: [addr('ann@x.com', 'Ann')],
  to: [addr('me@x.com'), addr('bob@x.com')],
  cc: [addr('cat@x.com'), addr('ME@x.com')],
  bcc: [],
  replyTo: [],
  date: '2026-12-01T10:00:00.000Z',
  seen: true,
  flagged: false,
  html: '<style>p{color:red}</style><p>Hello</p>',
  text: 'Hello\nthere',
  rawHeaders: '',
  attachments: [],
  ...over,
});

describe('signatures', () => {
  it('uses the "-- " separator and trims trailing whitespace', () => {
    expect(signatureBlock('Jo\nACME  \n')).toBe('-- \nJo\nACME');
    expect(signatureBlock('   ')).toBe('');
  });

  it('prefers the formatted signature and escapes the plain one', () => {
    expect(signatureHtml(compose({ signature: 'Jo <CEO>', signatureHtml: '' }))).toBe(
      '<p>--&nbsp;<br>Jo &lt;CEO&gt;</p>',
    );
    expect(signatureHtml(compose({ signature: 'Jo', signatureHtml: '<p><b>Jo</b></p>' }))).toBe(
      '<p>--&nbsp;</p><p><b>Jo</b></p>',
    );
    expect(signatureHtml(compose({ signatureHtml: '<p></p>' }))).toBe('');
  });
});

describe('new messages', () => {
  it('starts with room to type and the signature', () => {
    const d = newDraft(compose({ signature: 'Jo' }), ['a@x.com']);
    expect(d.to).toEqual(['a@x.com']);
    expect(d.bodyText).toBe('\n\n-- \nJo');
    expect(d.bodyHtml).toBe('<p></p><p></p><p>--&nbsp;<br>Jo</p>');
    expect(newDraft(compose({})).bodyHtml).toBe('<p></p>');
  });

  it('follows the default format preference', () => {
    expect(newDraft(compose({ format: 'text' })).format).toBe('text');
  });
});

describe('reply recipients', () => {
  it('replies to the sender, or Reply-To when set', () => {
    expect(replyRecipients(message(), 'me@x.com', false)).toEqual({ to: ['ann@x.com'], cc: [] });
    expect(
      replyRecipients(message({ replyTo: [addr('list@x.com')] }), 'me@x.com', false).to,
    ).toEqual(['list@x.com']);
  });

  it('copies everyone else on reply all, without yourself or duplicates', () => {
    expect(replyRecipients(message(), 'me@x.com', true)).toEqual({
      to: ['ann@x.com'],
      cc: ['bob@x.com', 'cat@x.com'],
    });
  });

  it('replies to the original recipients of your own message', () => {
    const own = message({
      from: [addr('me@x.com')],
      to: [addr('bob@x.com')],
      cc: [addr('cat@x.com')],
    });
    expect(replyRecipients(own, 'me@x.com', true)).toEqual({
      to: ['bob@x.com'],
      cc: ['cat@x.com'],
    });
  });
});

describe('reply and forward drafts', () => {
  it('quotes the original and keeps the thread', () => {
    const d = replyDraft(message(), prefs({ signature: 'Jo' }), 'me@x.com', false);
    expect(d.subject).toBe('Re: Plans');
    expect(d.inReplyToUid).toBe(7);
    expect(d.quote?.text).toMatch(/wrote:\n> Hello\n> there$/);
    expect(d.quote?.html).toContain('<blockquote');
    expect(d.quote?.html).not.toContain('<style');
    expect(d.bodyText).toBe('\n\n-- \nJo');
  });

  it('leaves the signature off replies when disabled', () => {
    const d = replyDraft(
      message(),
      prefs({ signature: 'Jo', signatureOnReply: false }),
      'me@x.com',
      false,
    );
    expect(d.bodyText).toBe('');
    expect(d.bodyHtml).toBe('<p></p>');
  });

  it('does not stack Re:/Fwd: prefixes', () => {
    expect(replyDraft(message({ subject: 'RE: Plans' }), prefs(), 'me@x.com', false).subject).toBe(
      'RE: Plans',
    );
    expect(forwardDraft(message({ subject: 'Fw: Plans' }), prefs()).subject).toBe('Fw: Plans');
  });

  it('forwards with the header block and the original attachments', () => {
    const file = {
      partId: '2',
      filename: 'a.pdf',
      contentType: 'application/pdf',
      size: 10,
      inline: false,
      contentId: null,
    };
    const image = { ...file, partId: '3', filename: 'logo.png', inline: true, contentId: '<l@x>' };
    const m = message({ attachments: [file, image] });
    const d = forwardDraft(m, prefs());
    expect(d.subject).toBe('Fwd: Plans');
    expect(d.to).toEqual([]);
    expect(d.quote?.text).toContain('From: Ann <ann@x.com>');
    expect(d.quote?.html).toContain('<style>');
    expect(d.sourceAttachments).toEqual({ folder: 'INBOX', uid: 7, parts: [file] });
    expect(copyableAttachments(m)).toEqual([file]);
  });
});

describe('assembling the sent body', () => {
  const quote = { html: '<p>old</p>', text: '> old' };

  it('puts the quote after your text, or before it', () => {
    expect(assembleHtml({ bodyHtml: '<p>new</p>', quote, replyPosition: 'above' })).toBe(
      `<p>new</p><div class="${QUOTE_CLASS}"><p>old</p></div>`,
    );
    expect(assembleHtml({ bodyHtml: '<p>new</p>', quote, replyPosition: 'below' })).toBe(
      `<div class="${QUOTE_CLASS}"><p>old</p></div><p>new</p>`,
    );
    expect(assembleText({ bodyText: 'new\n\n', quote, replyPosition: 'above' })).toBe(
      'new\n\n> old',
    );
    expect(assembleText({ bodyText: 'new', quote, replyPosition: 'below' })).toBe('> old\n\nnew');
    expect(assembleText({ bodyText: 'new', quote: null, replyPosition: 'below' })).toBe('new');
  });
});

describe('helpers', () => {
  it('turns text into paragraphs', () => {
    expect(textToHtml('a <b>\nc\n\nd')).toBe('<p>a &lt;b&gt;<br>c</p><p>d</p>');
  });

  it('normalizes and validates recipients', () => {
    expect(normalizeRecipient(' Jo <jo@x.com> ')).toBe('jo@x.com');
    expect(normalizeRecipient('mailto:jo@x.com')).toBe('jo@x.com');
    expect(isValidAddress('jo@x.com')).toBe(true);
    expect(isValidAddress('jo')).toBe(false);
  });

  it('notices a mentioned attachment, but not in the signature', () => {
    expect(mentionsAttachment('I attached the report')).toBe(true);
    expect(mentionsAttachment('See the attachment.')).toBe(true);
    expect(mentionsAttachment('Lunch?')).toBe(false);
    expect(mentionsAttachment('Lunch?\n-- \nSee attached terms')).toBe(false);
  });
});
