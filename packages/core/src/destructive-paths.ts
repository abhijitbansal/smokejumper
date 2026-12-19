import type { BrowserContext, Request } from 'playwright';
import { redactText } from './redact';
import type { LinkStatusCache } from './types';

/** Path words a signed-in run never requests: a path segment that starts with one (after decoding) is destructive. */
export const DESTRUCTIVE_WORDS = ['logout', 'logoff', 'signout', 'signoff', 'delete', 'destroy', 'deactivate', 'unsubscribe'] as const;

/** A path segment holding a run this long of letters and digits is shown as `REDACTED`: it may be a token. */
const TOKEN_RUN = /[A-Za-z0-9]{16,}/;
/** The most letters and digits a segment may hold, with its separators taken out, before a digit or mixed case makes it a token. */
const TOKEN_LENGTH = 16;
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
 * Whether a path segment may hold a token or personal data: a run of 16 letters and digits; an email (`@`, also as
 * `%40`); or, once `-` `_` `.` `~` and percent escapes are taken out (a UUID, base64url, base64 with its `+` and `/`
 * escaped), 16 or more letters and digits that hold a digit or both letter cases. A long word slug
 * (`how-to-delete-my-account`) has neither, so it stays readable.
 */
function mayHoldToken(segment: string): boolean {
  if (TOKEN_RUN.test(segment)) return true;
  if (decodeSegment(segment).includes('@')) return true;
  const bare = segment.replace(/%[0-9A-Fa-f]{2}/g, '').replace(/[-_.~]/g, '');
  return bare.length >= TOKEN_LENGTH && /^[A-Za-z0-9]+$/.test(bare) && (/\d/.test(bare) || (/[a-z]/.test(bare) && /[A-Z]/.test(bare)));
}

/**
 * A pathname made safe to record: secrets redacted, every segment that may hold a token replaced by `REDACTED`, then
 * a cut at 200 characters. A delete-confirm or unsubscribe link often carries a token in its path.
 */
export function maskPath(pathname: string): string {
  const masked = redactText(pathname)
    .split('/')
    .map((segment) => (mayHoldToken(segment) ? 'REDACTED' : segment))
    .join('/');
  return masked.slice(0, MAX_MASKED_PATH);
}

/** The pathnames a pass did not request because of the safety list: each masked when added, listed sorted and distinct. */
export interface SkippedPaths {
  add(pathname: string): void;
  /** Absent (undefined) when nothing was skipped, so a pass that skipped nothing carries no field. */
  list(): string[] | undefined;
}

export function createSkippedPaths(): SkippedPaths {
  const seen = new Set<string>();
  return {
    add: (pathname) => void seen.add(maskPath(pathname)),
    list: () => (seen.size === 0 ? undefined : [...seen].sort()),
  };
}

/**
 * `links` that notes the pathname of every probe the cache ended with `skipped`, whoever asked: a check that probes a
 * link whose redirect leads into a destructive path gets the wrapped cache and the hop is recorded all the same.
 */
export function recordSkippedProbes(links: LinkStatusCache, skipped: SkippedPaths): LinkStatusCache {
  return {
    check: async (url) => {
      const status = await links.check(url);
      if (status.skipped && status.finalUrl !== undefined) skipped.add(new URL(status.finalUrl).pathname);
      return status;
    },
  };
}

/** The empty answer given to a request the guard stops: it ends the request without a failure the app did not cause. */
const GUARDED_STATUS = 204;

export interface GuardOptions {
  /**
   * The URL the pass itself navigates to (a spec route or a flow's start page). The spec author chose that page, so a
   * navigation to exactly this URL is let through even when its path looks destructive (`/deleted-items`).
   */
  allowNavigationTo?: string;
}

/**
 * Whether the context holds a cookie that a request to `url` would carry. Cookies are not scoped by port, a non-Secure
 * cookie is not scoped by scheme, and a `Domain` cookie reaches every subdomain, so another origin can receive the
 * session of the page: Playwright does the domain, path and Secure matching, and sees a cookie set during the pass too.
 */
async function cookieReaches(context: BrowserContext, url: URL): Promise<boolean> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  try {
    return (await context.cookies(url.href)).length > 0;
  } catch {
    return false;
  }
}

/**
 * The headers that let a page read the empty answer to a cross-origin request: the answer is the tool's, not the other
 * server's, so it carries no CORS headers of its own and a `fetch` of it would reject, a defect the tool itself caused.
 */
function corsHeaders(request: Request): Record<string, string> {
  const headers = request.headers();
  const origin = headers['origin'];
  if (origin === undefined) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    vary: 'origin',
    ...(headers['access-control-request-method'] ? { 'access-control-allow-methods': headers['access-control-request-method'] } : {}),
    ...(headers['access-control-request-headers'] ? { 'access-control-allow-headers': headers['access-control-request-headers'] } : {}),
  };
}

/**
 * Ends every request of `context` whose path is destructive (a framework prefetch of a sign-out link, a script
 * navigation) and that goes to `origin` or to any other origin that the context's cookies reach, and passes every other
 * request on with `route.fallback()`, never `route.continue()`: the newest route runs first, and `continue()` would skip
 * the header route of `sendAccessTo` and a test context's blocker.
 * A stopped request is answered with an empty 204 and never reaches the server. An abort would show up in the run as
 * `net::ERR_BLOCKED_BY_CLIENT` and a rejected `fetch`, a defect the tool itself caused. A 204 to a navigation leaves
 * the page where it is.
 * Playwright does not hand a redirect hop to a route, so a request the server redirects into a destructive path is not
 * stopped. Playwright turns the browser's HTTP cache off for a context that has a route. A request of a service worker
 * is routed too (measured on Playwright 1.64.1 with Chromium: `destructive-guard.browser.test.ts`).
 */
export async function guardDestructiveRequests(
  context: BrowserContext,
  origin: string,
  skipped: SkippedPaths,
  options: GuardOptions = {},
): Promise<void> {
  const own = options.allowNavigationTo === undefined ? undefined : withoutHash(options.allowNavigationTo);
  await context.route('**/*', async (route) => {
    const request = route.request();
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return route.fallback();
    }
    if (!isDestructivePath(url.pathname)) return route.fallback();
    if (url.origin !== origin && !(await cookieReaches(context, url))) return route.fallback();
    if (own !== undefined && request.isNavigationRequest() && withoutHash(url.href) === own) return route.fallback();
    skipped.add(url.pathname);
    return route.fulfill({ status: GUARDED_STATUS, headers: corsHeaders(request) });
  });
}

function withoutHash(href: string): string {
  const url = new URL(href);
  url.hash = '';
  return url.href;
}
