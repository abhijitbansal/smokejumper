// Routes a run was told to leave out (D412): the globs of the config's `exclude` and of `--exclude`.
import { matchesExcludeGlobs, type HttpOptions } from '@smokejumper/spec';
import type { StorageState } from './auth-state';
import { isDestructivePath } from './destructive-paths';
import { DEFAULT_EXCLUDES } from './page-pass-state';
import { isSameSiteMove } from './landing';
import { firstStoppedHop } from './redirect-follow';
import { MAX_EXCLUDED_PATHS, MAX_EXCLUDED_PATTERNS } from './run-record';
import type { RunExcluded } from './types';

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
  const ofSite = (hop: URL): boolean => hop.origin === own.origin || isSameSiteMove(own.href, hop.href);
  const leftOut = (hop: URL): boolean => hop.href !== own.href && ofSite(hop) && matchesExcludeGlobs(globs, hop.pathname);
  const stopped = await firstStoppedHop(url, {
    ...(http ? { http } : {}),
    ...(storageState !== undefined ? { storageState } : {}),
    ...(deadline !== undefined ? { deadline } : {}),
    ...(limitMs !== undefined ? { limitMs } : {}),
    // the rule protects the session, which only the site's own hops carry
    stops: (hop) => leftOut(hop) || (carries && hop.href !== own.href && ofSite(hop) && isDestructivePath(hop.pathname)),
  });
  return stopped !== undefined && leftOut(stopped) ? stopped.pathname : undefined;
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
