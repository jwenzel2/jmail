import { describe, expect, it } from 'vitest';
import { sanitizeEmailHtml } from './sanitize.js';

describe('sanitizeEmailHtml', () => {
  it('keeps <style> blocks so newsletters keep their layout', () => {
    const out = sanitizeEmailHtml('<style>.box{color:red}</style><div class="box">Hi</div>');
    expect(out).toContain('<style>.box{color:red}</style>');
    expect(out).toContain('<div class="box">Hi</div>');
  });

  it('strips @import and expression() from styles', () => {
    const out = sanitizeEmailHtml(
      '<style>@import url("https://track.example/x.css");p{width:expression(alert(1))}</style>',
    );
    expect(out).not.toContain('@import');
    expect(out).not.toMatch(/expression\s*\(/i);
  });

  it('still removes scripts and event handlers around styles', () => {
    const out = sanitizeEmailHtml(
      '<style>p{}</style><script>alert(1)</script><img src="https://x" onerror="alert(1)">',
    );
    expect(out).not.toContain('<script');
    expect(out).not.toContain('alert(1)</script>');
    expect(out).not.toContain('onerror');
  });

  it('cannot break out of a style block', () => {
    const out = sanitizeEmailHtml('<style>p{}</style ><img src=x onerror=alert(1)></style>');
    expect(out).not.toContain('onerror');
  });

  it('removes every link target when links are disabled', () => {
    const out = sanitizeEmailHtml(
      '<a href="https://phish.example/x"><b>Click</b></a> <a href="mailto:a@b.c">Mail</a> <a href="tel:1">Call</a>',
      { disableLinks: true },
    );
    expect(out).not.toMatch(/href|phish\.example|mailto:|tel:/);
    expect(out).toContain('<b>Click</b>');
  });
});
