/**
 * The one place a credential in a URL is removed (D178). `buildReport` runs every string of a report through
 * `redactDeep`, so a finding, a page result, a flow error, a warning and the run's baseURL all pass here, and so
 * does every output rendered from the report (HTML, JUnit, the PR comment); the request log of a page pass uses
 * `redactText` too. Names are kept so a reader can still see which parameter carried a value.
 */

/** A query parameter whose value is a credential, by its name (case-insensitive substring: `access_token`, `apiKey`, `X-Amz-Signature`). */
const SENSITIVE_QUERY_NAME = /token|key|secret|sig|code|auth|session|passw|pwd|credential|jwt|bearer|otp|nonce/i;
export const REDACTED = 'REDACTED';

// `?`, `&` or `;` (an HTML-escaped `&amp;`), a name, `=`, a value; the value stops at the next parameter, a fragment,
// whitespace, a quote, an angle bracket or a closing bracket
const QUERY_PAIR = /([?&;])([^=&#?;\s"'<>)\]]+)=([^&#\s"'<>)\]]*)/g;
// `scheme://user:password@host`: the user info has no `/`, `?`, `#` or `@` in it
const USER_INFO = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/?#@"'<>]+)@/gi;

function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/**
 * The text with the user info of every URL in it and the value of every sensitive query parameter replaced by
 * `REDACTED`, in a full URL (`https://host/a?token=x`) and in a bare path (`/a?token=x`) alike. Text with neither
 * is returned as it is. Idempotent.
 */
export function redactText(text: string): string {
  if (!text.includes('?') && !text.includes('@')) return text;
  return text
    .replace(USER_INFO, (_m, scheme: string) => `${scheme}${REDACTED}@`)
    .replace(QUERY_PAIR, (match, sep: string, name: string) => (SENSITIVE_QUERY_NAME.test(decoded(name)) ? `${sep}${name}=${REDACTED}` : match));
}

/** A copy of `value` with `redactText` applied to every string in it (object keys are kept as they are). */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactText(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => redactDeep(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item)])) as T;
  }
  return value;
}
