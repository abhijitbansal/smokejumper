import type { BrowserContext } from 'playwright';
import { redactText } from './redact';
import type { LinkStatusCache } from './types';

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
 * Ends every request of `context` to `origin` whose path is destructive (a framework prefetch of a sign-out link, a
 * script navigation) and passes every other request on with `route.fallback()`, never `route.continue()`: the newest
 * route runs first, and `continue()` would skip the header route of `sendAccessTo` and a test context's blocker.
 * A stopped request is answered with an empty 204 and never reaches the server. An abort would show up in the run as
 * `net::ERR_BLOCKED_BY_CLIENT` and a rejected `fetch`, a defect the tool itself caused. A 204 to a navigation leaves
 * the page where it is.
 * Playwright does not hand a redirect hop to a route, so a request the server redirects into a destructive path is not
 * stopped. Playwright turns the browser's HTTP cache off for a context that has a route.
 */
export async function guardDestructiveRequests(
  context: BrowserContext,
  origin: string,
  skipped: SkippedPaths,
  options: GuardOptions = {},
): Promise<void> {
  const own = options.allowNavigationTo === undefined ? undefined : withoutHash(options.allowNavigationTo);
  await context.route('**/*', (route) => {
    const request = route.request();
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return route.fallback();
    }
    if (url.origin !== origin || !isDestructivePath(url.pathname)) return route.fallback();
    if (own !== undefined && request.isNavigationRequest() && withoutHash(url.href) === own) return route.fallback();
    skipped.add(url.pathname);
    return route.fulfill({ status: GUARDED_STATUS });
  });
}

function withoutHash(href: string): string {
  const url = new URL(href);
  url.hash = '';
  return url.href;
}
