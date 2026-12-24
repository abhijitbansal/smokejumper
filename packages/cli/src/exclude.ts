// `exclude` and `--exclude` (D412): what a command leaves out, and what it says of it.
import { addressPaths, maskPath, routeOfUrl } from '@smokejumper/core';
import { isExcludeGlob, matchesRouteGlobs, resolveSpecUrl, type ResolvedConfig, type Spec } from '@smokejumper/spec';
import { errorText } from './error-text';
import { plainLine, redactTyped } from './text';

/** How many left-out paths the terminal line names before it counts the rest. */
const NAMED_PATHS = 10;

export interface Exclusion {
  /** `exclude` of the config and `--exclude`: what is not loaded at all. `crawl.exclude` is not in them: it stays what it was. */
  globs: string[];
  /** What `run.excluded.patterns` stores: the globs, and `crawl.exclude` in a crawl. None in a crawl of another site. */
  patterns: string[];
  /** How many globs there were, set only when `patterns` may not list them. */
  patternCount?: number;
  /** The URL paths (masked) of the specs that were left out before the run. */
  paths: string[];
  /** The routes of those specs. */
  routes: string[];
  /** What the lines of the terminal name, such as "exclude in the config and --exclude". */
  by: string;
}

/** Commander's collector of the repeatable `--exclude <glob>`. */
export const collectExclude = (value: string, previous: string[] | undefined): string[] => [...(previous ?? []), value];

export const EXCLUDE_OPTION = ['--exclude <glob>', 'leave out the pages this path glob matches, such as /admin/** (repeat it for more; adds to the config)'] as const;

/** Why a `--exclude` value cannot be used, or null. */
export function excludeProblem(values: readonly string[] | undefined): string | null {
  const bad = (values ?? []).find((v) => !isExcludeGlob(v));
  return bad === undefined ? null : `--exclude must be a path glob that starts with / or * (got "${plainLine(redactTyped(bad))}")`;
}

const listed = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** What the command leaves out, or undefined when nothing tells it to leave anything out. */
export function exclusionOf(config: ResolvedConfig, flags: readonly string[] | undefined, kind: { crawl?: boolean; anonymous?: boolean } = {}): Exclusion | undefined {
  const globs = [...new Set([...config.exclude, ...(flags ?? [])])];
  const crawlOnly = kind.crawl ? config.crawl.exclude : [];
  if (globs.length === 0 && crawlOnly.length === 0) return undefined;
  const by = listed([
    ...(config.exclude.length > 0 ? ['exclude in the config'] : []),
    ...((flags?.length ?? 0) > 0 ? ['--exclude'] : []),
    ...(crawlOnly.length > 0 ? ['crawl.exclude'] : []),
  ]);
  const patterns = [...new Set([...globs, ...crawlOnly])];
  // the report of a crawl of another site says how many globs there were and never which (D412)
  const told = kind.anonymous ? { patterns: [], patternCount: patterns.length } : { patterns };
  return { globs, ...told, paths: [], routes: [], by };
}

/** Whether a glob names a spec's route or a path of the address it is visited at, the one behind a hash included (D452). */
export const excludesAddress = (globs: readonly string[], route: string, address: URL): boolean => addressPaths(address).some((path) => matchesRouteGlobs(globs, route, path));

/** The specs that stay, and the exclusion with the routes and paths of those that are left out. */
export function leaveOutSpecs(specs: readonly Spec[], exclusion: Exclusion, baseURL: string): { specs: Spec[]; exclusion: Exclusion } {
  const kept: Spec[] = [];
  const paths: string[] = [];
  const routes: string[] = [];
  for (const spec of specs) {
    const { route, url } = spec.frontmatter;
    const address = new URL(resolveSpecUrl(baseURL, url ?? route));
    if (!excludesAddress(exclusion.globs, route, address)) {
      kept.push(spec);
      continue;
    }
    paths.push(maskPath(routeOfUrl(address)));
    routes.push(route);
  }
  return { specs: kept, exclusion: { ...exclusion, paths, routes } };
}

/**
 * What `impact` prints with `exclude`: an excluded route is neither an affected spec nor a new route, so that whoever reads
 * the answer does not run or draft it. One warning names what was left out.
 */
export function impactWithout<T extends { affected: string[]; reason: Record<string, string[]>; newRoutes: string[]; warnings: string[] }>(
  result: T,
  specs: readonly Spec[],
  config: ResolvedConfig,
): T {
  const exclusion = exclusionOf(config, undefined);
  if (exclusion === undefined) return result;
  const affected = specs.filter((s) => result.affected.includes(s.id));
  const gone = affected.filter((s) => !leaveOutSpecs(affected, exclusion, config.baseURL).specs.includes(s)).map((s) => s.id);
  const goneRoutes = result.newRoutes.filter((r) => matchesRouteGlobs(exclusion.globs, r));
  if (gone.length === 0 && goneRoutes.length === 0) return result;
  return {
    ...result,
    affected: result.affected.filter((id) => !gone.includes(id)),
    reason: Object.fromEntries(Object.entries(result.reason).filter(([id]) => !gone.includes(id))),
    newRoutes: result.newRoutes.filter((r) => !goneRoutes.includes(r)),
    warnings: [...result.warnings, `left out by exclude: ${[...gone, ...goneRoutes].join(', ')}`],
  };
}

/** The one terminal line of what a run left out, or undefined when it left nothing out. */
export function excludedSentence(excluded: { paths: string[]; more: number } | undefined, by: string): string | undefined {
  const total = (excluded?.paths.length ?? 0) + (excluded?.more ?? 0);
  if (excluded === undefined || total === 0) return undefined;
  const named = excluded.paths.slice(0, NAMED_PATHS);
  const rest = total - named.length;
  return `excluded: ${total} ${total === 1 ? 'route' : 'routes'} left out by ${by}: ${plainLine(named.join(', '))}${rest > 0 ? ` and ${rest} more` : ''}`;
}

/** The terminal line of the links `crawl.excludeQuery` left out, or undefined when there was none (D438). */
export function queryExcludedSentence(excluded: { byQuery?: number } | undefined): string | undefined {
  const links = excluded?.byQuery;
  return links === undefined ? undefined : `excluded: ${links} ${links === 1 ? 'link' : 'links'} left out by their query (crawl.excludeQuery)`;
}

/** What says that a run has nothing to do because every selected spec is left out. */
export function everySpecLeftOut(by: string, bySpecFlag: boolean): string {
  return errorText(`every selected spec is left out by ${by}: nothing to run${bySpecFlag ? ' (an exclude wins over --spec)' : ''}`);
}

/**
 * Whether a route was left out on purpose, so that its entries of the baseline stay under `--prune`: a glob names it, its
 * spec was left out, or the run left its page out on the way (`excludedPaths`, a redirect to an excluded page).
 */
export function leftOutRoute(
  exclusion: Exclusion | undefined,
  targets: ReadonlyArray<{ spec: Spec; url: string }>,
  excludedPaths: readonly string[],
  baseURL: string,
): (route: string) => boolean {
  if (exclusion === undefined) return () => false;
  const pathOf = (url: string): string => maskPath(routeOfUrl(new URL(resolveSpecUrl(baseURL, url))));
  const redirected = targets.filter((t) => excludedPaths.includes(pathOf(t.url))).map((t) => t.spec.frontmatter.route);
  const globs = [...exclusion.globs, ...exclusion.patterns];
  const routes = new Set([...exclusion.routes, ...redirected, ...excludedPaths]);
  return (route) => routes.has(route) || matchesRouteGlobs(globs, route);
}
