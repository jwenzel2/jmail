// Remote-content detection for sanitized message HTML. This only decides
// whether to show the "Remote images blocked" banner; the iframe's CSP
// (`img-src data:`) is what actually stops remote loads.
//
// sanitize-html entity-encodes quotes inside attribute values, so a style of
// `background:url("https://x")` arrives as `url(&quot;https://x&quot;)`.
const QUOTE = `(?:["']|&quot;|&#34;|&#39;|&apos;)`;
const REMOTE_URL = `(?:https?:)?//`;

const REMOTE_PATTERNS: RegExp[] = [
  // <img src=…>, <… background=…>, srcset, poster
  new RegExp(`\\b(?:src|srcset|background|poster)\\s*=\\s*${QUOTE}?\\s*${REMOTE_URL}`, 'i'),
  // CSS url(…) in style attributes
  new RegExp(`url\\(\\s*${QUOTE}?\\s*${REMOTE_URL}`, 'i'),
  // CSS @import
  new RegExp(`@import\\s+(?:url\\()?\\s*${QUOTE}?\\s*${REMOTE_URL}`, 'i'),
];

/** True when the HTML references remote images or other remote resources. */
export function hasRemoteContent(html: string | null | undefined): boolean {
  if (!html) return false;
  return REMOTE_PATTERNS.some((re) => re.test(html));
}
