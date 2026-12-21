import { request as pwRequest, type APIRequestContext } from 'playwright';
import type { HttpOptions } from '@smokejumper/spec';
import type { StorageState } from './auth-state';
import { apiContextOptions, httpContextOptions } from './http-access';

/** How many redirects of one chain are followed. */
const MAX_HOPS = 20;
const HOP_TIMEOUT_MS = 10_000;
/** A GET reads the headers only, which is all of the answer that is used; a server that streams its body is not waited for. */
const GET_HOP_TIMEOUT_MS = 3_000;
/** How long one probe may take, whatever the deadline of the run is. */
export const PROBE_LIMIT_MS = 20_000;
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

/** What one hop answered: the next hop, that it is a page, or that nothing could be read of it. */
type Answer = URL | 'page' | 'failed';

async function ask(current: URL, method: 'HEAD' | 'GET', a: Asking): Promise<Answer> {
  const left = a.deadline - Date.now();
  if (left <= 0) return 'failed';
  const api = current.origin === a.origin ? a.own : a.other;
  const limit = method === 'GET' ? GET_HOP_TIMEOUT_MS : HOP_TIMEOUT_MS;
  try {
    const res = await api.fetch(current.href, {
      method,
      maxRedirects: 0,
      timeout: Math.min(limit, left),
      failOnStatusCode: false,
      // one byte is enough for the headers; a server that honours it does not send a body
      ...(method === 'GET' ? { headers: { range: 'bytes=0-0' } } : {}),
    });
    const status = res.status();
    const location = res.headers()['location'];
    await res.dispose();
    if (REDIRECT_STATUSES.has(status) && location !== undefined) return new URL(location, current);
    return status < 400 ? 'page' : 'failed';
  } catch {
    // a timeout or a network error: nothing was read of this hop
    return 'failed';
  }
}

/** One hop: HEAD, and a GET of the same hop when the HEAD could not be read. The hops before it are not asked again. */
async function askHop(current: URL, a: Asking): Promise<Answer> {
  const head = await ask(current, 'HEAD', a);
  return head === 'failed' ? ask(current, 'GET', a) : head;
}

async function follow(url: string, a: Asking): Promise<Seen> {
  let current = new URL(url);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') return 'page';
    if (a.stops(current)) return { stopped: current };
    const answer = await askHop(current, a);
    if (answer === 'failed') return 'unseen';
    if (answer === 'page') return 'page';
    current = answer;
  }
  return 'unseen';
}

/**
 * Asks `url` by hand, hop by hop, also through other origins, and answers with the first hop `stops` names, which is not
 * requested. The `http` options and the saved sign-in go to the origin of `url` only. Undefined when the chain ended without
 * such a hop, or when its end was not seen.
 */
export async function firstStoppedHop(
  url: string,
  options: { http?: HttpOptions; storageState?: string | StorageState; stops: (hop: URL) => boolean; deadline?: number; limitMs?: number },
): Promise<URL | undefined> {
  const { http, storageState, stops, limitMs = PROBE_LIMIT_MS } = options;
  // the run's deadline, and a limit of the probe's own, so that a slow chain cannot use up the time of the run
  const deadline = Math.min(options.deadline ?? Number.POSITIVE_INFINITY, Date.now() + limitMs);
  const origin = new URL(url).origin;
  const own = await pwRequest.newContext({ ...(storageState !== undefined ? { storageState } : {}), ...apiContextOptions(http, origin) });
  // made inside the try, so that the context that carries the sign-in is closed when the other cannot be made
  let other: APIRequestContext | undefined;
  try {
    other = await pwRequest.newContext(httpContextOptions(http));
    const seen = await follow(url, { own, other, origin, stops, deadline });
    return typeof seen === 'object' ? seen.stopped : undefined;
  } finally {
    await own.dispose();
    await other?.dispose();
  }
}
