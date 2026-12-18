import type { UserPrefs } from '@jmail/shared';

type ComposePrefs = UserPrefs['compose'];

/** The RFC 3676 "-- " separator followed by the signature, or '' if none. */
export function signatureBlock(signature: string): string {
  return signature.trim() ? `-- \n${signature.replace(/\s+$/, '')}` : '';
}

/** Body of a new message: blank lines to type in, then the signature. */
export function newMessageBody(compose: ComposePrefs): string {
  const sig = signatureBlock(compose.signature);
  return sig ? `\n\n${sig}` : '';
}

/**
 * Body of a reply or forward (signature only if `signatureOnReply`). With the reply "above" the quote, the user
 * types at the top and the signature sits between their text and the quote;
 * "below" puts the quote first.
 */
export function respondBody(quoted: string, compose: ComposePrefs): string {
  const sig = compose.signatureOnReply ? signatureBlock(compose.signature) : '';
  if (compose.replyPosition === 'below') {
    return `${quoted}\n\n\n${sig ? `\n${sig}` : ''}`;
  }
  return `\n\n${sig ? `${sig}\n\n` : ''}${quoted}`;
}
