import { describe, expect, it } from 'vitest';
import { hasRemoteContent } from './remoteContent';

describe('hasRemoteContent', () => {
  it('detects quoted and unquoted img src', () => {
    expect(hasRemoteContent('<img src="https://t.example/p.gif">')).toBe(true);
    expect(hasRemoteContent("<img src='http://t.example/p.gif'>")).toBe(true);
    expect(hasRemoteContent('<img src=https://t.example/p.gif>')).toBe(true);
  });

  it('detects protocol-relative URLs', () => {
    expect(hasRemoteContent('<img src="//t.example/p.gif">')).toBe(true);
  });

  it('detects entity-encoded CSS url() from sanitize-html', () => {
    expect(
      hasRemoteContent('<td style="background:url(&quot;https://t.example/bg.png&quot;)">'),
    ).toBe(true);
    expect(hasRemoteContent('<div style="background-image: url(https://t.example/a)">')).toBe(
      true,
    );
  });

  it('detects background and srcset attributes', () => {
    expect(hasRemoteContent('<table background="https://t.example/bg.png">')).toBe(true);
    expect(hasRemoteContent('<img srcset="https://t.example/a.png 2x">')).toBe(true);
  });

  it('ignores inline and cid images and plain links', () => {
    expect(hasRemoteContent('<img src="data:image/png;base64,AAAA">')).toBe(false);
    expect(hasRemoteContent('<img src="cid:logo@x">')).toBe(false);
    expect(hasRemoteContent('<a href="https://example.com">link</a>')).toBe(false);
    expect(hasRemoteContent(null)).toBe(false);
  });
});
