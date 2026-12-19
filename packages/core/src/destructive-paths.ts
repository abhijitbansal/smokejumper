import { redactText } from './redact';

/** Path words a signed-in run never requests: a path segment that starts with one (after decoding) is destructive. */
export const DESTRUCTIVE_WORDS = ['logout', 'logoff', 'signout', 'signoff', 'delete', 'destroy', 'deactivate', 'unsubscribe'] as const;

/** A path segment holding a run this long of letters and digits is shown as `REDACTED`: it may be a token. */
const TOKEN_RUN = /[A-Za-z0-9]{16,}/;
/** The most characters of a masked path that are kept. */
const MAX_MASKED_PATH = 200;

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Whether a request pathname names a logout or delete style action. The server decodes percent escapes and an app may
 * write the word with `-` or `_` in it, so each segment is decoded, lower-cased and stripped of both before it is read.
 */
export function isDestructivePath(pathname: string): boolean {
  return pathname.split('/').some((segment) => {
    const word = decodeSegment(segment).toLowerCase().replace(/[-_]/g, '');
    return DESTRUCTIVE_WORDS.some((destructive) => word.startsWith(destructive));
  });
}

/**
 * A pathname made safe to record: secrets redacted, every segment that may hold a token replaced by `REDACTED`, then
 * a cut at 200 characters. A delete-confirm or unsubscribe link often carries a token in its path.
 */
export function maskPath(pathname: string): string {
  const masked = redactText(pathname)
    .split('/')
    .map((segment) => (TOKEN_RUN.test(segment) ? 'REDACTED' : segment))
    .join('/');
  return masked.slice(0, MAX_MASKED_PATH);
}
