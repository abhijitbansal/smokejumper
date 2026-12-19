import type { BrowserContext, BrowserContextOptions } from 'playwright';
import type { HttpOptions } from '@smokejumper/spec';

/**
 * Access to a protected preview (D154). The values are secrets: they go to the one origin being tested and nowhere
 * else, and this module never logs, returns in a message or stores them. A Playwright trace still records the
 * requests it sent, so a trace holds them; that is why the Action leaves traces out of the upload by default.
 */

/** Whether `http` holds a header or a credential to send: such a request carries credentials as a saved sign-in does (D304). */
export function hasHttpAccess(http: HttpOptions | undefined): boolean {
  return Object.keys(http?.headers ?? {}).length > 0 || http?.credentials !== undefined;
}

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
    // 'always': there is no redirect to leak to, so offer the credentials up front instead of waiting for a challenge
    ...(http?.credentials ? { httpCredentials: { ...http.credentials, origin, send: 'always' as const } } : {}),
    ...(http?.headers && Object.keys(http.headers).length > 0 ? { extraHTTPHeaders: http.headers } : {}),
  };
}

/**
 * Gives a browser context access to the app at `origin`.
 *
 * `http.headers` are added to every request the context sends to `origin`: the first one, each hop of a redirect,
 * images, scripts and fetches. A request to any other origin goes out as it was, so a third party never sees a bypass
 * token and a cross-origin fetch triggers no CORS preflight over a header the page did not set. A header the page
 * sent itself is replaced by the configured one of the same name.
 *
 * `http.credentials` are offered to `origin` only, and only after it answers 401 with a Basic challenge (Playwright's
 * origin-scoped credentials). They are never sent up front, so an app redirect to another origin cannot carry the
 * password there. Call this after `tracing.start`: a trace writes the context options out in clear, and credentials
 * set later are not among them.
 *
 * KNOWN LIMIT (headers only): Playwright routes only the first request of a redirect chain; every later hop inherits
 * that route and Playwright re-applies the headers it was continued with. So when the app itself answers any request
 * (a page, an image, a fetch) with a redirect to another origin (an OAuth hop to an identity provider, say), that
 * origin receives `http.headers`, and so does every origin the chain passes through after it. Answering the request
 * with `route.fetch` and `route.fulfill` would avoid that, but the hop that follows a fulfilled redirect is not
 * routed, so a same-origin redirect would then reach the protected app without the header and answer 401 (read in
 * the playwright-core 1.64.1 source, `_onRequest` and `InterceptableRequest`, and measured in fix round 2). Pinned by
 * three tests in http-access.browser.test.ts (a page, a chain, an image and a fetch), documented in docs/config.md, D154 and D156. Do not put a secret in
 * `http.headers` that must not reach an identity provider.
 */
export async function sendAccessTo(context: BrowserContext, http: HttpOptions | undefined, origin: string): Promise<void> {
  const added = new Map(Object.entries(http?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  if (http?.credentials) {
    await context.setHTTPCredentials({ username: http.credentials.username, password: http.credentials.password, origin });
  }
  if (added.size === 0) return;
  await context.route('**/*', (route) => {
    const request = route.request();
    let target: string;
    try {
      target = new URL(request.url()).origin;
    } catch {
      return route.fallback();
    }
    if (target !== origin) return route.fallback();
    return route.fallback({ headers: { ...request.headers(), ...Object.fromEntries(added) } });
  });
}
