import { request as pwRequest, type APIRequestContext } from 'playwright';
import { ConfigError } from '@smokejumper/spec';
import { InfraError } from './errors';
import { addressPaths } from './hash-page';
import { apiContextOptions, httpContextOptions } from './http-access';
import { createLinkStatusCache } from './link-status';
import type { PagePassResult } from './page-pass';
import { isLeftOut, leftOutByQuery, leftOutByRobots, skipHop, type ProbeCache, type RunSession } from './run-session';
import type { LinkStatusCache, RunOutcome } from './types';

type LinkGuard = Parameters<typeof createLinkStatusCache>[1];

/**
 * One request context per trusted origin: its Basic credentials are tied to that origin, so a crawl that moves to
 * `www.` or `https` needs its own (F9). Made when its first probe asks.
 */
function securedContexts(s: RunSession, storageState: string | undefined) {
  const secured = new Map<string, Promise<{ context: APIRequestContext; cache: LinkStatusCache }>>();
  const securedFor = (origin: string) => {
    let entry = secured.get(origin);
    if (!entry) {
      entry = pwRequest
        .newContext({ ...(storageState ? { storageState } : {}), ...apiContextOptions(s.plan.http, origin) })
        .then((context) => ({ context, cache: createLinkStatusCache(context, { skip: (url) => skipHop(s, url) }) }));
      secured.set(origin, entry);
    }
    return entry;
  };
  return { secured, securedFor };
}

/** The probe cache of a run that sends http access: a trusted origin is probed with it, any other without. */
async function openSecuredCache(s: RunSession, plain: APIRequestContext, storageState: string | undefined, guardOptions: LinkGuard): Promise<ProbeCache> {
  const { secured, securedFor } = securedContexts(s, storageState);
  // The origin of `baseURL` is made now, so a failure ends the run here; another trusted origin is made when its first probe asks.
  try {
    await securedFor(new URL(s.plan.baseURL).origin);
  } catch (e) {
    await plain.dispose();
    throw e;
  }
  const without = createLinkStatusCache(plain, guardOptions);
  const links: LinkStatusCache = {
    check: async (url, again) => {
      // a URL that does not parse goes to the plain probe, which answers it as a failed request (F19)
      let origin: string | undefined;
      try {
        origin = new URL(url).origin;
      } catch {
        origin = undefined;
      }
      if (origin === undefined || !s.trustedOrigins.has(origin)) return without.check(url, again);
      return (await securedFor(origin)).cache.check(url, again);
    },
  };
  return {
    api: plain,
    apiFor: async (url) => {
      const { origin } = new URL(url);
      return s.trustedOrigins.has(origin) ? (await securedFor(origin)).context : plain;
    },
    links,
    dispose: async () => {
      await plain.dispose();
      for (const entry of secured.values()) {
        try {
          await (await entry).context.dispose();
        } catch {
          // creation failed earlier
        }
      }
    },
  };
}

async function openProbeCache(s: RunSession, name: string | undefined, skipDestructiveHops: boolean): Promise<ProbeCache> {
  let storageState: string | undefined;
  if (name !== undefined) {
    if (!s.deps.auth) throw new InfraError(`spec requires auth state "${name}" but no auth provider was given`);
    storageState = await s.deps.auth.storageStatePath(name);
  }
  // Probes of the app under test carry the http options; a probe of any other origin (a spec page on another
  // site, D154) goes through a context that has none, so a secret never reaches it.
  const plain = await pwRequest.newContext({ ...(storageState ? { storageState } : {}), ...httpContextOptions(s.plan.http) });
  // A cache that carries credentials never requests a logout or delete path, nor a redirect hop into one: a saved
  // sign-in (the state file is in `plain`, so the `without` cache below carries cookies too) or the http access of a
  // `secured` cache. Only a cache with neither keeps its 0.2 requests.
  // With no credential, a probe stops only before a page that `exclude` or `--exclude` names (D412), that
  // `crawl.excludeQuery` does (D438) or that robots.txt disallows (D439).
  const leftOutOnly = { skip: (url: URL) => addressPaths(url).some((path) => isLeftOut(s, path)) || leftOutByQuery(s, url) || leftOutByRobots(s, url) };
  const guardOptions = name !== undefined || skipDestructiveHops ? { skip: (url: URL) => skipHop(s, url) } : leftOutOnly;
  // With no header and no credential there is nothing to keep from another origin: one context serves them all.
  if (!s.hasAccess) return { api: plain, apiFor: async () => plain, links: createLinkStatusCache(plain, guardOptions) };
  return openSecuredCache(s, plain, storageState, guardOptions);
}

/** What a page answers to a GET, as far as two spellings of one address are compared (D439). */
export interface PageAnswer {
  title: string;
  length: number;
}

const ANSWER_TIMEOUT_MS = 10_000;
/** How much of the longer of two lengths may differ and still be one page: a token or a time that changes with each load. */
const SAME_LENGTH = 0.02;

/** The text of the first `<title>`, found by index so that no page makes the search go over itself again. */
function titleOf(html: string): string {
  const open = html.search(/<title[\s>]/i);
  const from = open < 0 ? -1 : html.indexOf('>', open);
  if (from < 0) return '';
  const to = html.indexOf('<', from + 1);
  return html.slice(from + 1, to < 0 ? undefined : to).trim();
}

/** What `url` answers, asked as the link probe asks it, or null when that is no page to compare: no redirect is followed. */
export async function pageAnswer(cache: ProbeCache, url: string): Promise<PageAnswer | null> {
  try {
    const res = await (await cache.apiFor(url)).get(url, { maxRedirects: 0, timeout: ANSWER_TIMEOUT_MS, failOnStatusCode: false });
    try {
      if (!res.ok()) return null;
      const body = await res.body();
      return { title: titleOf(body.toString('utf8')), length: body.length };
    } finally {
      await res.dispose();
    }
  } catch {
    return null;
  }
}

/** Whether two answers are one page: the same title and nearly the same length. */
export const samePage = (a: PageAnswer, b: PageAnswer): boolean => a.title === b.title && Math.abs(a.length - b.length) <= SAME_LENGTH * Math.max(a.length, b.length);

/**
 * The probe cache of an auth state (`name`) or of none. `skipDestructive` makes a cache that has no sign-in of its own
 * keep from a logout or delete path as well: a link found on a signed-in page is probed so, whoever it belongs to.
 */
export function authFor(s: RunSession, name: string | undefined, skipDestructiveHops = false): Promise<ProbeCache> {
  const key = `${name ?? 'none'}${name === undefined && skipDestructiveHops ? '#guarded' : ''}`;
  let p = s.caches.get(key);
  if (!p) {
    p = openProbeCache(s, name, skipDestructiveHops);
    s.caches.set(key, p);
  }
  return p;
}

/** Closes every probe cache the run opened. */
export async function disposeProbes(s: RunSession): Promise<void> {
  for (const p of s.caches.values()) {
    try {
      const entry = await p;
      await (entry.dispose ? entry.dispose() : entry.api.dispose());
    } catch {
      // creation failed earlier
    }
  }
}

/**
 * A page of a spec with `auth` was sent to the login page: sign in again with the state's setup script (once per
 * run, however many pages ask) and return the new state file, or null when that is not possible (D141).
 */
async function refreshAuth(s: RunSession, authName: string, route: string): Promise<string | null> {
  if (!s.deps.auth?.refresh) return null;
  try {
    const path = await s.deps.auth.refresh(authName);
    if (path !== null) s.refreshNotes.add(`auth state "${authName}" looked expired (${route} was sent to the login page); setup ran again`);
    return path;
  } catch (e) {
    // a setup script that is missing or has no default function is the config error it is when the state file is
    // absent (exit 2 with the partial report), not a note that lets every page gate
    if (e instanceof ConfigError) throw e;
    s.refreshNotes.add(`auth state "${authName}" could not be refreshed: ${(e as Error).message.split('\n')[0]}`);
    return null;
  }
}

const sentToLogin = (found: RunOutcome['findings'] | PagePassResult['findings']): boolean =>
  found.some((f) => f.checkId === 'page' && f.target === 'redirected-to-login');

/**
 * Runs a pass with the spec's saved sign-in; when the page was sent to the login page, signs in again once and runs it
 * once more with the new state file.
 */
export async function passWithRefresh<R extends { findings: RunOutcome['findings'] | PagePassResult['findings'] }>(
  s: RunSession,
  authName: string | undefined,
  route: string,
  storageState: string | undefined,
  pass: (state: string | undefined) => Promise<R>,
): Promise<R> {
  let result = await pass(storageState);
  if (authName !== undefined && sentToLogin(result.findings)) {
    const fresh = await refreshAuth(s, authName, route);
    if (fresh) result = await pass(fresh);
  }
  return result;
}

/**
 * The spec's auth state when it has no `setup` script, so only `auth from-chrome` or `login` can renew it: a login
 * redirect then names the command. Not told from `refresh()` returning null, which also means "this run made the state".
 */
export function byHandState(s: RunSession, authName: string | undefined): string | undefined {
  return authName !== undefined && s.deps.auth?.hasSetup?.(authName) === false ? authName : undefined;
}
