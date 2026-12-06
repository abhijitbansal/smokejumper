import type { BrowserContext, BrowserContextOptions } from 'playwright';
import type { HttpOptions } from '@smokejumper/spec';

/**
 * Access to a protected preview (D154). The values are secrets: they go to the one origin being tested and nowhere
 * else, and this module never logs, returns in a message or stores them. A Playwright trace still records the
 * requests it sent, so a trace holds them; that is why the Action leaves traces out of the upload by default.
 */

/** Browser context options for `http`. Only the TLS opt-out: a trace writes the context options out in clear. */
export function httpContextOptions(http: HttpOptions | undefined): Pick<BrowserContextOptions, 'ignoreHTTPSErrors'> {
  return http?.ignoreHTTPSErrors !== undefined ? { ignoreHTTPSErrors: http.ignoreHTTPSErrors } : {};
}

/**
 * Options for the API request context that probes links. Link probes only ask the page's own origin and follow
 * redirects by hand (D153), so a context-wide header reaches no other origin. It records no trace.
 */
export function apiContextOptions(http: HttpOptions | undefined, origin: string) {
  return {
    ...httpContextOptions(http),
    // 'always': like the browser contexts, offer the credentials up front instead of waiting for a 401 challenge
    ...(http?.credentials ? { httpCredentials: { ...http.credentials, origin, send: 'always' as const } } : {}),
    ...(http?.headers && Object.keys(http.headers).length > 0 ? { extraHTTPHeaders: http.headers } : {}),
  };
}

/**
 * Adds `http.headers`, and an `Authorization: Basic` header for `http.credentials`, to every request the context
 * sends to `origin`: the first one, each hop of a redirect, images, scripts and fetches. A request to any other
 * origin goes out as it was, so a third party never sees a bypass token or a password, and a cross-origin fetch
 * triggers no CORS preflight over a header the page did not set. An `Authorization` header the page set itself wins.
 *
 * KNOWN LIMIT: Playwright routes only the first request of a redirect chain, and Chromium carries the overridden
 * headers (Authorization included) onto every hop. So when the app itself answers a request with a redirect to another
 * origin (an OAuth hop to an identity provider, say), that origin receives the headers on that one redirected request.
 * Pinned by a test in http-access.browser.test.ts, documented in docs/config.md and D154.
 * (Credentials are not given to the context as `httpCredentials`: a trace writes those out in clear.)
 */
export async function sendAccessTo(context: BrowserContext, http: HttpOptions | undefined, origin: string): Promise<void> {
  const added = new Map(Object.entries(http?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  const credentials = http?.credentials;
  const basic = credentials ? `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}` : undefined;
  if (added.size === 0 && basic === undefined) return;
  await context.route('**/*', (route) => {
    const request = route.request();
    let target: string;
    try {
      target = new URL(request.url()).origin;
    } catch {
      return route.fallback();
    }
    if (target !== origin) return route.fallback();
    const sent = request.headers();
    const preemptive: Record<string, string> =
      basic !== undefined && !('authorization' in sent) && !added.has('authorization') ? { authorization: basic } : {};
    return route.fallback({ headers: { ...sent, ...preemptive, ...Object.fromEntries(added) } });
  });
}
