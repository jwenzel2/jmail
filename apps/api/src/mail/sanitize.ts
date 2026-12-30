import sanitizeHtml from 'sanitize-html';

/**
 * Sanitizes email HTML for safe display. Strips scripts, event handlers, and
 * dangerous URL schemes. Remote-content *loading* (tracking pixels) is blocked
 * separately by a Content-Security-Policy on the sandboxed iframe in the SPA,
 * so we keep <img> tags here and let the client decide whether to load them.
 * `disableLinks` (Junk messages) drops every link target, leaving the text.
 */
export function sanitizeEmailHtml(
  html: string,
  { disableLinks = false }: { disableLinks?: boolean } = {},
): string {
  const sanitized = sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      'img',
      'center',
      'font',
      'span',
      'u',
      's',
      'del',
      'ins',
      // Newsletters lay themselves out with <style> blocks; without them they
      // render as an unstyled jumble. CSS cannot run script, and both clients
      // block its remote loads (web: sandboxed iframe + CSP; Android: no JS and
      // network blocked until the user loads images).
      'style',
    ]),
    // Required to keep <style>; its contents are filtered by stripCssImports.
    allowVulnerableTags: true,
    // The default list also drops the text of <style> elements.
    nonTextTags: ['script', 'textarea', 'option', 'noscript'],
    allowedAttributes: {
      '*': [
        'style',
        'class',
        'align',
        'width',
        'height',
        'bgcolor',
        'color',
        'dir',
        'valign',
        'colspan',
        'rowspan',
        'title',
      ],
      a: disableLinks ? [] : ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height', 'title'],
      font: ['color', 'face', 'size'],
      table: ['border', 'cellpadding', 'cellspacing', 'width', 'bgcolor'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'cid', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'cid', 'data'] },
    allowProtocolRelative: false,
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer nofollow' }),
    },
  });
  return stripCssImports(sanitized);
}

/** Removes `@import` rules (remote stylesheets) and `expression()` from <style> blocks. */
function stripCssImports(html: string): string {
  return html.replace(
    /(<style[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_m, open: string, css: string, close: string) =>
      `${open}${css.replace(/@import\b[^;]*;?/gi, '').replace(/expression\s*\(/gi, 'x(')}${close}`,
  );
}
