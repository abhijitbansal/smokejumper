import { request as pwRequest, type APIRequestContext } from 'playwright';
import type { HttpOptions } from '@smokejumper/spec';
import type { StorageState } from './auth-state';
import { apiContextOptions, httpContextOptions } from './http-access';

/** How many redirects of one chain are followed. */
const MAX_HOPS = 20;
const HOP_TIMEOUT_MS = 10_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

interface Asking {
  /** carries the project's headers, credentials and cookies: it asks the page's own origin only */
  own: APIRequestContext;
  /** carries nothing: it asks every other origin of the chain */
  other: APIRequestContext;
  origin: string;
  /** a hop that is not requested; the chain ends there */
  stops: (hop: URL) => boolean;
  /** `Date.now()` after which nothing more is asked */
  deadline: number;
}

/** Where a chain was stopped, that it ended on a page, or that its end was not seen (too long, an error, no time left). */
type Seen = { stopped: URL } | 'page' | 'unseen';

async function follow(url: string, method: 'HEAD' | 'GET', ask: Asking): Promise<Seen> {
  let current = new URL(url);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') return 'page';
    if (ask.stops(current)) return { stopped: current };
    const left = ask.deadline - Date.now();
    if (left <= 0) return 'unseen';
    const api = current.origin === ask.origin ? ask.own : ask.other;
    const res = await api.fetch(current.href, { method, maxRedirects: 0, timeout: Math.min(HOP_TIMEOUT_MS, left), failOnStatusCode: false });
    const status = res.status();
    const location = res.headers()['location'];
    await res.dispose();
    if (!REDIRECT_STATUSES.has(status) || location === undefined) return status < 400 ? 'page' : 'unseen';
    current = new URL(location, current);
  }
  return 'unseen';
}

/** A HEAD chain, then a GET chain when the HEAD did not reach a page: the hop that was stopped at, or undefined. */
async function stoppedAt(url: string, ask: Asking): Promise<URL | undefined> {
  for (const method of ['HEAD', 'GET'] as const) {
    try {
      const seen = await follow(url, method, ask);
      if (seen === 'page') return undefined;
      if (seen !== 'unseen') return seen.stopped;
    } catch {
      // a timeout or a network error: the end was not seen; the page is loaded and judged by where it lands
    }
  }
  return undefined;
}

/**
 * Asks `url` by hand, hop by hop, also through other origins, and answers with the first hop `stops` names, which is not
 * requested. The `http` options and the saved sign-in go to the origin of `url` only. Undefined when the chain ended without
 * such a hop, or when its end was not seen.
 */
export async function firstStoppedHop(
  url: string,
  options: { http?: HttpOptions; storageState?: string | StorageState; stops: (hop: URL) => boolean; deadline?: number },
): Promise<URL | undefined> {
  const { http, storageState, stops, deadline = Number.POSITIVE_INFINITY } = options;
  const origin = new URL(url).origin;
  const own = await pwRequest.newContext({ ...(storageState !== undefined ? { storageState } : {}), ...apiContextOptions(http, origin) });
  const other = await pwRequest.newContext(httpContextOptions(http));
  try {
    return await stoppedAt(url, { own, other, origin, stops, deadline });
  } finally {
    await own.dispose();
    await other.dispose();
  }
}
