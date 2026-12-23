// Routes a run was told to leave out (D412): the globs of the config's `exclude` and of `--exclude`.
import { DEFAULT_LOGIN_PATHS, matchesExcludeGlobs, type HttpOptions } from '@smokejumper/spec';
import type { StorageState } from './auth-state';
import { isDestructivePath, maskPath } from './destructive-paths';
import { addressPaths, routeOfUrl } from './hash-page';
import { DEFAULT_EXCLUDES } from './page-pass-state';
import { classifyLanding, isSameSiteMove } from './landing';
import { firstStoppedHop } from './redirect-follow';
import { MAX_EXCLUDED_PATHS, MAX_EXCLUDED_PATTERNS } from './run-record';
import type { RunExcluded } from './types';

/** The origin of `own`, or another scheme or `www.` of its host: the site that `exclude` speaks of. */
const isOfSite = (own: URL, hop: URL): boolean => hop.origin === own.origin || isSameSiteMove(own.href, hop.href);

/**
 * The path (masked) of the excluded page that a loaded page moved to, or undefined when it is not left out (D412). Only a
 * page of the site can be: a page that was sent to another origin is a finding whatever the globs say. A landing that is a
 * sign-in problem without `exclude` (a login path, or for a spec that signs in another path, D181) stays that finding.
 */
export function movedToExcluded(
  asked: string,
  landed: string,
  options: { globs: readonly string[]; loginPaths?: readonly string[]; signedIn: boolean },
): string | undefined {
  const own = new URL(asked);
  const to = new URL(landed);
  // the page asked for is never one of them: an excluded route is left out before its pass
  if (!isOfSite(own, to) || routeOfUrl(to) === routeOfUrl(own) || !addressPaths(to).some((path) => matchesExcludeGlobs(options.globs, path))) return undefined;
  // the landing's path on the asked origin: another scheme or `www.` of the site is judged by its path, as the probe before a page judges it
  const problem = classifyLanding(asked, `${own.origin}${to.pathname}${to.hash}`, { loginPaths: options.loginPaths ?? DEFAULT_LOGIN_PATHS, signedIn: options.signedIn });
  return problem === null ? maskPath(routeOfUrl(to)) : undefined;
}

/**
 * The path of the excluded page of the site that `url` redirects to, asked by hand hop by hop so that the excluded page itself
 * is never requested; undefined when no redirect of the chain goes to one, or when its end was not seen (the page is then
 * loaded, and left out by where it lands). The site is the origin of `url`, and another scheme or `www.` of its host. A probe
 * that carries credentials also stops before a logout or delete path of the site (D304), which is not an exclude: the pass of the
 * page judges that. A hop of another site carries nothing of the session, so the rule does not apply to it.
 */
export async function redirectIntoLeftOut(
  url: string,
  options: { globs: readonly string[]; http?: HttpOptions; storageState?: string | StorageState; deadline?: number; limitMs?: number },
): Promise<string | undefined> {
  const { globs, http, storageState, deadline, limitMs } = options;
  const carries = storageState !== undefined || http?.credentials !== undefined || Object.keys(http?.headers ?? {}).length > 0;
  const own = new URL(url);
  const ofSite = (hop: URL): boolean => isOfSite(own, hop);
  const leftOut = (hop: URL): boolean => hop.href !== own.href && ofSite(hop) && addressPaths(hop).some((path) => matchesExcludeGlobs(globs, path));
  // another scheme or `www.` of the site is asked without the sign-in: where it sends such a visitor says nothing of the page
  let askedSignedOut = false;
  const stopped = await firstStoppedHop(url, {
    ...(http ? { http } : {}),
    ...(storageState !== undefined ? { storageState } : {}),
    ...(deadline !== undefined ? { deadline } : {}),
    ...(limitMs !== undefined ? { limitMs } : {}),
    stops: (hop) => {
      // the rule protects the session, which only the site's own hops carry
      const stop = leftOut(hop) || (carries && hop.href !== own.href && ofSite(hop) && addressPaths(hop).some(isDestructivePath));
      if (!stop && carries && hop.origin !== own.origin && ofSite(hop)) askedSignedOut = true;
      return stop;
    },
  });
  return stopped !== undefined && !askedSignedOut && leftOut(stopped) ? routeOfUrl(stopped) : undefined;
}

type Told = { patterns: readonly string[]; paths: readonly string[]; patternCount?: number };

/**
 * Every path that was left out, before the run (`told.paths`) and during it (`met`, what a crawl did not visit), sorted and
 * distinct. A link that only the built-in logout globs name is not one the run was told of. A path of `byRedirect` is: a page the
 * run was asked for and a redirect or a script took to an excluded page, whatever its own name is.
 */
export function leftOutPaths(told: Told, met: readonly string[] = [], byRedirect: readonly string[] = []): string[] {
  const redirected = new Set(byRedirect);
  const named = met.filter((path) => redirected.has(path) || !matchesExcludeGlobs(DEFAULT_EXCLUDES, path) || matchesExcludeGlobs(told.patterns, path));
  return [...new Set([...told.paths, ...named])].sort();
}

/** `run.excluded`: the globs, and the left-out paths cut to the limits of the schema. A glob that was cut is counted, so that a reader knows the list is not all of them. */
export function runExcludedOf(told: Told, met: readonly string[] = [], byRedirect: readonly string[] = []): RunExcluded {
  const paths = leftOutPaths(told, met, byRedirect);
  const cutGlobs = Math.max(0, told.patterns.length - MAX_EXCLUDED_PATTERNS);
  const patternCount = (told.patternCount ?? 0) + cutGlobs;
  return {
    patterns: told.patterns.slice(0, MAX_EXCLUDED_PATTERNS),
    paths: paths.slice(0, MAX_EXCLUDED_PATHS),
    more: Math.max(0, paths.length - MAX_EXCLUDED_PATHS),
    ...(told.patternCount !== undefined || cutGlobs > 0 ? { patternCount } : {}),
  };
}
