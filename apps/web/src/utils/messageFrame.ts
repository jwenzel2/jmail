/**
 * The srcdoc for showing email HTML in a sandboxed iframe. The CSP blocks
 * scripts and all remote loads, except images when `allowImages` is set.
 */
export function buildSrcDoc(html: string, allowImages: boolean): string {
  const imgSrc = allowImages ? 'img-src http: https: data: cid:;' : 'img-src data:;';
  const csp = `default-src 'none'; ${imgSrc} style-src 'unsafe-inline'; font-src data:;`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font-family:system-ui,sans-serif;margin:8px;color:#222;word-wrap:break-word}img{max-width:100%}a{color:#2f6fed}</style></head><body>${html}</body></html>`;
}
