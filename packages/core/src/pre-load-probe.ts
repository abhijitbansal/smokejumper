import { request as pwRequest } from 'playwright';
import type { HttpOptions } from '@smokejumper/spec';
import { destructiveRoute, maskPath } from './destructive-paths';
import { hashQueryListed, routeOfUrl } from './hash-page';
import { apiContextOptions } from './http-access';
import { createLinkStatusCache } from './link-status';
import type { StorageState } from './auth-state';

/**
 * Why a page that would carry credentials is not loaded (F4, D352). The browser does not hand a redirect hop to a route, so
 * the guard of a context cannot stop a chain that leads into a logout or delete path, and `http.headers` are re-applied on
 * every later hop of a chain that leaves the origin and comes back. The page is asked by hand first, hop by hop.
 */
export type PreLoadRefusal =
  /** the probe stopped before a hop that `skip` names, and requested nothing there; `at` is that hop's URL */
  | { kind: 'stopped'; at: string }
  /** the first redirect that leaves the origin; `landed` is its URL, never requested */
  | { kind: 'left-origin'; landed: string }
  /** more than 5 same-origin redirects, a timeout or a network error (`error`): the end of the chain was not seen */
  | { kind: 'unseen'; error?: string };

/**
 * The hops a pass that carries credentials never asks: a logout or delete address (`destructiveRoute`) and a hash whose
 * query holds a parameter of `excludeQuery`, except the page the pass itself was given when a spec's author chose it
 * (`ownUrl`, as the browser guard lets that navigation through).
 */
export function skipDestructiveHop(ownUrl?: string, excludeQuery: readonly string[] = []): (hop: URL) => boolean {
  const own = ownUrl === undefined ? undefined : new URL(ownUrl);
  return (hop) => hop.href !== own?.href && (destructiveRoute(hop, own) !== undefined || hashQueryListed(hop, excludeQuery));
}

const NEVER_REQUESTED = 'which a run that carries a saved sign-in, http.headers or http.credentials never requests';

/** What a page that was not loaded says, when the probe stopped before a logout or delete path (`at` is that hop's URL); masked. */
export const refusedAtDestructive = (at: string): string => {
  const to = new URL(at);
  return `it redirects to a logout or delete path (${maskPath(destructiveRoute(to) ?? routeOfUrl(to))}), ${NEVER_REQUESTED}`;
};

/** What a page that was not loaded says, when the probe could not see the end of its chain. */
export const REFUSED_CHAIN_UNSEEN =
  'its redirect chain could not be followed to its end, and a run that carries a saved sign-in, http.headers or http.credentials never loads a page it cannot see the end of';

/** A chain of too many redirects cannot be followed; any other error is a connection that broke, and the message names it. */
const unseenMessage = (error: string | undefined): string => (error === undefined || error.startsWith('too many redirects') ? REFUSED_CHAIN_UNSEEN : `${REFUSED_CHAIN_UNSEEN} (${error})`);

/**
 * Asks `url` with the credentials the page would carry (`storageState`, `http`) and follows its redirects by hand. Undefined
 * when the chain ended on a page on the same origin and no hop was one `skip` names; else the reason to load nothing. The
 * context carries the `http` options for the page's own origin only. A HEAD, then a GET if the HEAD failed: one extra request
 * per page.
 */
export async function refuseBeforeLoad(
  url: string,
  options: { http?: HttpOptions; storageState?: string | StorageState; skip: (hop: URL) => boolean; timeoutMs?: number },
): Promise<PreLoadRefusal | undefined> {
  const api = await pwRequest.newContext({
    ...(options.storageState !== undefined ? { storageState: options.storageState } : {}),
    ...apiContextOptions(options.http, new URL(url).origin),
  });
  try {
    const status = await createLinkStatusCache(api, { skip: options.skip, ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}) }).check(url);
    if (status.skipped && status.finalUrl !== undefined) return { kind: 'stopped', at: status.finalUrl };
    if (status.leftOrigin === true && status.finalUrl !== undefined) return { kind: 'left-origin', landed: status.finalUrl };
    if (status.status !== null) return undefined;
    return { kind: 'unseen', ...(status.error === undefined ? {} : { error: status.error }) };
  } finally {
    await api.dispose();
  }
}

/** How a pass that was refused before its load reports it: an `unreachable` finding, or the landing finding of another origin. */
export type GuardedLoadRefusal =
  | { kind: 'unreachable'; message: string; stoppedPath?: string }
  | { kind: 'redirected-offsite'; landed: string };

/**
 * The refusal of a pass that carries credentials, before it loads `url` (F4, D352), or undefined when the chain ends on the
 * page's own origin and touches no logout or delete path. `ownUrl` is the one URL a spec's author chose, which the pass may
 * load even when its path looks destructive (a crawl chooses none).
 */
export async function refuseGuardedLoad(
  url: string,
  options: { http?: HttpOptions; storageState?: string; ownUrl?: string; excludeQuery?: readonly string[] },
): Promise<GuardedLoadRefusal | undefined> {
  const refusal = await refuseBeforeLoad(url, {
    ...(options.http ? { http: options.http } : {}),
    ...(options.storageState !== undefined ? { storageState: options.storageState } : {}),
    skip: skipDestructiveHop(options.ownUrl, options.excludeQuery),
  });
  if (refusal === undefined) return undefined;
  if (refusal.kind === 'left-origin') return { kind: 'redirected-offsite', landed: refusal.landed };
  return refusal.kind === 'stopped' ? stoppedRefusal(new URL(refusal.at)) : { kind: 'unreachable', message: unseenMessage(refusal.error) };
}

/** A hop that only its query stopped is no logout or delete path: it goes on no path list (D438), and no value of it is named. */
function stoppedRefusal(at: URL): GuardedLoadRefusal {
  const route = destructiveRoute(at);
  if (route !== undefined) return { kind: 'unreachable', message: refusedAtDestructive(at.href), stoppedPath: route };
  return { kind: 'unreachable', message: `it redirects to an address that acts by its query (${maskPath(routeOfUrl(at))}, crawl.excludeQuery), ${NEVER_REQUESTED}` };
}
