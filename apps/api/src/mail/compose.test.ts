import { describe, expect, it } from 'vitest';
import { extractDataImages, headerFromBlock, htmlToPlainText, replyThreading } from './compose.js';

const PNG = Buffer.from('fake-png-bytes').toString('base64');

describe('extractDataImages', () => {
  it('turns data: images into cid: references with attachments', () => {
    const { html, images } = extractDataImages(
      `<p>Hi</p><img alt="x" src="data:image/png;base64,${PNG}"><img src='data:image/jpeg;base64,${PNG}'>`,
      'example.com',
    );
    expect(images).toHaveLength(2);
    expect(images[0]).toMatchObject({ contentType: 'image/png', filename: 'image-1.png' });
    expect(images[1]).toMatchObject({ contentType: 'image/jpeg', filename: 'image-2.jpg' });
    expect(images[0]!.content.toString()).toBe('fake-png-bytes');
    expect(images[0]!.cid).toMatch(/@example\.com$/);
    expect(html).toBe(
      `<p>Hi</p><img alt="x" src="cid:${images[0]!.cid}"><img src='cid:${images[1]!.cid}'>`,
    );
  });

  it('leaves remote and cid images alone', () => {
    const input = '<img src="https://example.com/a.png"><img src="cid:abc@x">';
    expect(extractDataImages(input)).toEqual({ html: input, images: [] });
  });
});

describe('htmlToPlainText', () => {
  it('keeps quotes, lists and links readable', () => {
    const text = htmlToPlainText(
      '<p>Hello <a href="https://example.com">site</a></p><ul><li>one</li></ul><blockquote><p>quoted</p></blockquote><img src="data:image/png;base64,AAAA">',
    );
    expect(text).toContain('Hello site [https://example.com]');
    expect(text).toContain('* one');
    expect(text).toContain('> quoted');
    expect(text).not.toContain('data:');
  });
});

describe('threading helpers', () => {
  it('reads a folded header', () => {
    const block = 'Subject: hi\r\nReferences: <a@x>\r\n <b@x>\r\nFrom: me\r\n';
    expect(headerFromBlock(block, 'references')).toBe('<a@x> <b@x>');
    expect(headerFromBlock(block, 'in-reply-to')).toBeUndefined();
    // Long ids often start on the line after the header name.
    const wrapped = 'References:\r\n <a@x>\r\n <b@x>\r\n';
    expect(headerFromBlock(wrapped, 'references')?.trim()).toBe('<a@x> <b@x>');
  });

  it('appends the parent to its reference chain once', () => {
    expect(replyThreading('<c@x>', '<a@x> <b@x>')).toEqual({
      inReplyTo: '<c@x>',
      references: '<a@x> <b@x> <c@x>',
    });
    expect(replyThreading('<c@x>', '<c@x>').references).toBe('<c@x>');
    expect(replyThreading('<c@x>').references).toBe('<c@x>');
  });
});
