// Routes a run was told to leave out (D412): the globs of the config's `exclude` and of `--exclude`.
import { matchesExcludeGlobs, type HttpOptions } from '@smokejumper/spec';
import { isDestructivePath } from './destructive-paths';
import { DEFAULT_EXCLUDES } from './page-pass-state';
import { refuseBeforeLoad } from './pre-load-probe';
import { MAX_EXCLUDED_PATHS, MAX_EXCLUDED_PATTERNS } from './run-record';
import type { RunExcluded } from './types';

/**
 * The path of the excluded page that `url` redirects to, asked by hand hop by hop so that the excluded page itself is never
 * requested; undefined when no redirect of the chain goes to one. A probe that carries credentials also stops before a
 * logout or delete path (D304), which is not an exclude: the pass of the page judges that.
 */
export async function redirectIntoLeftOut(
  url: string,
  options: { globs: readonly string[]; http?: HttpOptions; storageState?: string },
): Promise<string | undefined> {
  const { globs, http, storageState } = options;
  const carries = storageState !== undefined || http?.credentials !== undefined || Object.keys(http?.headers ?? {}).length > 0;
  const own = new URL(url).href;
  const leftOut = (hop: URL): boolean => hop.href !== own && matchesExcludeGlobs(globs, hop.pathname);
  const refusal = await refuseBeforeLoad(url, {
    ...(http ? { http } : {}),
    ...(storageState !== undefined ? { storageState } : {}),
    skip: (hop) => leftOut(hop) || (carries && hop.href !== own && isDestructivePath(hop.pathname)),
  });
  if (refusal?.kind !== 'stopped') return undefined;
  const stopped = new URL(refusal.at);
  return leftOut(stopped) ? stopped.pathname : undefined;
}

/**
 * `run.excluded`: the globs, and the paths left out before the run (`told.paths`) and during it (`met`, what a crawl did not
 * visit), sorted and distinct and cut to the limits of the schema. A path that only the built-in logout globs name is not
 * one the run was told of.
 */
export function runExcludedOf(told: { patterns: readonly string[]; paths: readonly string[]; patternCount?: number }, met: readonly string[] = []): RunExcluded {
  const named = met.filter((path) => !matchesExcludeGlobs(DEFAULT_EXCLUDES, path) || matchesExcludeGlobs(told.patterns, path));
  const paths = [...new Set([...told.paths, ...named])].sort();
  return {
    patterns: told.patterns.slice(0, MAX_EXCLUDED_PATTERNS),
    paths: paths.slice(0, MAX_EXCLUDED_PATHS),
    more: Math.max(0, paths.length - MAX_EXCLUDED_PATHS),
    ...(told.patternCount !== undefined ? { patternCount: told.patternCount } : {}),
  };
}
