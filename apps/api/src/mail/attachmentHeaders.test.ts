import { describe, expect, it } from 'vitest';
import { attachmentHeaders } from './attachmentHeaders.js';

describe('attachmentHeaders', () => {
  it('downloads an HTML part without a filename instead of displaying it', () => {
    const headers = attachmentHeaders({ filename: null, contentType: 'text/html' });
    expect(headers['content-disposition']).toMatch(/^attachment; filename="attachment"/);
    expect(headers['content-security-policy']).toContain('sandbox');
    expect(headers['x-content-type-options']).toBe('nosniff');
  });

  it('cannot be made to inject headers through the name or type', () => {
    const headers = attachmentHeaders({
      filename: 'a"\r\nSet-Cookie: x=1',
      contentType: 'text/html\r\nSet-Cookie: x=1',
    });
    expect(headers['content-type']).toBe('application/octet-stream');
    expect(headers['content-disposition']).not.toMatch(/[\r\n]/);
    expect(headers['content-disposition']).toContain('filename="a___Set-Cookie: x=1"');
  });

  it('keeps names that are not ASCII', () => {
    const headers = attachmentHeaders({ filename: 'résumé.pdf', contentType: 'application/pdf' });
    expect(headers['content-disposition']).toBe(
      `attachment; filename="r_sum_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`,
    );
  });
});
