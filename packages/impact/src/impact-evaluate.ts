import {
  browserRoute,
  escalate,
  ignored,
  isInside,
  pagesUnder,
  shown,
  sourcesFor,
  specsForRoute,
  unmapped,
  type FileResult,
  type ImpactCtx,
} from './impact-context';
import { basePathEscalation, globalReason, ignoreVerdict, tsconfigEscalation, unmappedDetail, walkUp, type Walk } from './impact-walk';
import { isYamlSpecName } from './impact-yaml';
import type { ChangedFile } from './types';

/** What the walk from a changed file to the routes has selected so far. */
interface RouteState {
  select: Set<string>;
  mapped: boolean;
  newRoutes: string[];
  /** metadata reached alongside a page or API route is ignored */
  metadata: string[];
  reachedRoute: boolean;
}

const resultOf = (st: RouteState): FileResult => ({
  select: [...st.select],
  newRoutes: st.newRoutes,
  ...(st.reachedRoute ? { reachedRoute: true as const } : {}),
});

/** 1. smokejumper's own files: a spec file selects its spec, a cache file its spec; nothing else here is app code. */
function ownFileResult(ctx: ImpactCtx, yamls: Map<string, FileResult>, change: ChangedFile, rel: string): FileResult | null {
  const { specsDir, cacheDir, specIds } = ctx;
  if (specsDir !== '' && rel.startsWith(`${specsDir}/`)) {
    const name = rel.slice(specsDir.length + 1);
    // A YAML spec file selects only the entries that changed; its selection was computed before the loop (it needs git).
    if (isYamlSpecName(name)) return change.status === 'D' ? ignored() : (yamls.get(change.path) ?? ignored());
    if (name.includes('/') || !name.endsWith('.md') || change.status === 'D') return ignored();
    const id = name.slice(0, -'.md'.length);
    if (specIds.has(id)) return { select: [id], newRoutes: [] };
    return { ...ignored(), warning: `${rel}: changed spec file is not among the loaded specs (it may not parse), so it selects nothing` };
  }
  if (cacheDir !== '' && rel.startsWith(`${cacheDir}/`)) {
    const name = rel.slice(cacheDir.length + 1);
    const id = !name.includes('/') && name.endsWith('.json') ? name.slice(0, -'.json'.length) : null;
    return id !== null && specIds.has(id) ? { select: [id], newRoutes: [] } : ignored();
  }
  return null;
}

/** The result for a walk that ends the file's evaluation: a global file, a Pages Router file, a graph that cannot narrow, an unknown base path. */
function escalationOfWalk(ctx: ImpactCtx, rel: string, walk: Walk, mapped: boolean): FileResult | null {
  if (walk.global !== null) return escalate(rel, 'global', walk.global);
  // A Pages Router file may serve any route; the walk cannot tell which, so the selection could miss one.
  if (walk.unroutable.length > 0) {
    const files = walk.unroutable.join(', ');
    return unmapped(rel, `reaches ${files}, a Pages Router file that ${ctx.adapter.name} does not map to a route`);
  }
  // The graph misses some importers (.astro files): a walk from a non-page file cannot narrow the pages.
  if (ctx.adapter.partialImportGraph === true && ctx.adapter.classify(rel)?.kind !== 'page' && !mapped) {
    return unmapped(rel, "reaches no route the import graph can fully see (it does not read .astro files), and no spec's sources glob matches it");
  }
  return walk.routes.size > 0 ? basePathEscalation(ctx, rel) : null;
}

/** Every route reached, as a page or through a layout, selects its specs or is a new route. */
function selectRoutes(ctx: ImpactCtx, walk: Walk, st: RouteState): void {
  for (const route of walk.routes) {
    st.mapped = true;
    st.reachedRoute = true;
    const ids = specsForRoute(ctx, route);
    for (const id of ids) st.select.add(id);
    if (ids.length === 0) st.newRoutes.push(browserRoute(ctx, route));
  }
}

/**
 * The graph cannot see which pages fetch an API route, so each API route the change reaches
 * must be covered by a sources glob, even when the change also reaches pages.
 */
function uncoveredApi(ctx: ImpactCtx, rel: string, walk: Walk): FileResult | null {
  if (walk.apis.includes(rel) && sourcesFor(ctx, rel).length === 0) {
    return unmapped(rel, "API route handler that no spec's sources glob matches");
  }
  const uncovered = walk.apis.filter((api) => api !== rel && sourcesFor(ctx, api).length === 0);
  if (uncovered.length === 0) return null;
  const routesText = uncovered.length === 1 ? `API route ${uncovered[0]}` : `API routes ${uncovered.join(', ')}`;
  return unmapped(rel, `reaches ${routesText}, which no spec's sources glob matches`);
}

/** 5. walk the import graph up to routes; the result that ends the evaluation, or null when the walk only added to `st`. */
function walkToRoutes(ctx: ImpactCtx, rel: string, st: RouteState): FileResult | null {
  const unreadable = tsconfigEscalation(ctx, rel);
  if (unreadable !== null) return unreadable;
  const walk = walkUp(ctx, rel);
  const stop = escalationOfWalk(ctx, rel, walk, st.mapped);
  if (stop !== null) return stop;
  st.metadata = walk.metadata;
  selectRoutes(ctx, walk, st);
  const uncovered = uncoveredApi(ctx, rel, walk);
  if (uncovered !== null) return uncovered;
  for (const api of walk.apis) {
    st.mapped = true;
    for (const id of sourcesFor(ctx, api)) st.select.add(id);
  }
  return null;
}

/** 4. sources globs, 5. the import graph, 7. nothing selected it and it reached no route. */
function evaluateLive(ctx: ImpactCtx, rel: string): FileResult {
  const select = new Set(sourcesFor(ctx, rel));
  const st: RouteState = { select, mapped: select.size > 0, newRoutes: [], metadata: [], reachedRoute: false };
  if (ctx.mapsRoutes) {
    const stop = walkToRoutes(ctx, rel, st);
    if (stop !== null) return stop;
  }
  if (!st.mapped) return unmapped(rel, unmappedDetail(ctx, rel, st.metadata));
  return resultOf(st);
}

/** The surviving target of a rename (following chains of renames), or null. */
function renameTarget(ctx: ImpactCtx, gitPath: string): string | null {
  const seen = new Set([gitPath]);
  let next = ctx.changes.renames.get(gitPath);
  while (next !== undefined && !seen.has(next)) {
    if (ctx.statusOf.get(next) !== 'D') return next;
    seen.add(next);
    next = ctx.changes.renames.get(next);
  }
  return null;
}

/** 6. a deleted file is classified by its path alone: a deleted page never adds a new route; the surviving pages a deleted layout covered do, when they have no spec. */
function evaluateDeleted(ctx: ImpactCtx, results: Map<string, FileResult>, gitPath: string, rel: string): FileResult {
  const entry = ctx.adapter.classify(rel);
  // A deleted Pages Router file may have served any route, so a sources glob cannot narrow it (D187).
  if (entry?.kind === 'unroutable') {
    return unmapped(rel, `deleted, and it is a Pages Router file that ${ctx.adapter.name} does not map to a route`);
  }
  if ((entry?.kind === 'page' && entry.route !== undefined) || (entry?.kind === 'layout' && entry.coversDir !== undefined)) {
    const unknownBasePath = basePathEscalation(ctx, rel);
    if (unknownBasePath !== null) return unknownBasePath;
  }
  const select = new Set(sourcesFor(ctx, rel));
  const st: RouteState = { select, mapped: select.size > 0, newRoutes: [], metadata: [], reachedRoute: false };
  if (entry?.kind === 'page' && entry.route !== undefined) {
    st.mapped = true;
    st.reachedRoute = true;
    for (const id of specsForRoute(ctx, entry.route)) select.add(id);
  } else if (entry?.kind === 'layout' && entry.coversDir !== undefined) {
    for (const page of pagesUnder(ctx, entry.coversDir)) {
      st.mapped = true;
      st.reachedRoute = true;
      const ids = specsForRoute(ctx, page.route);
      for (const id of ids) select.add(id);
      if (ids.length === 0) st.newRoutes.push(browserRoute(ctx, page.route));
    }
  }
  if (st.mapped) return resultOf(st);
  // A renamed file is judged by its new name, which was evaluated in the first pass.
  const target = renameTarget(ctx, gitPath);
  const moved = target === null ? undefined : results.get(target);
  if (moved !== undefined && moved.ignored !== true) return { select: moved.select, newRoutes: [], ...(moved.reachedRoute ? { reachedRoute: true as const } : {}) };
  return escalate(rel, 'deleted', 'deleted, and its path maps to no route');
}

/**
 * A file outside the project root that an ignore glob names. Markdown there is still source when a spec's `sources` or the
 * import graph names it, by the same rules as inside the project; anything else stays ignored.
 */
function evaluateOutsideIgnored(ctx: ImpactCtx, results: Map<string, FileResult>, change: ChangedFile, file: string): FileResult {
  if (!/\.mdx?$/i.test(file)) return ignored();
  const verdict = ignoreVerdict(ctx, change, file);
  if (verdict !== null) return verdict;
  return change.status !== 'D' ? evaluateLive(ctx, file) : evaluateDeleted(ctx, results, change.path, file);
}

/**
 * The result for one changed file: ignored, an escalation, or the specs it selects. `yamls` holds the selections of the
 * changed YAML spec files; `results` holds the results so far (a deleted rename source leans on its target's).
 */
export function evaluate(ctx: ImpactCtx, yamls: Map<string, FileResult>, results: Map<string, FileResult>, change: ChangedFile): FileResult {
  const gitPath = change.path;
  // Runs a previous `run` or `crawl` left behind are not app changes, wherever runsDir points.
  if (ctx.runsDir !== '' && shown(ctx, gitPath).startsWith(`${ctx.runsDir}/`)) return ignored();
  if (!isInside(ctx, gitPath)) {
    const file = shown(ctx, gitPath);
    if (ctx.ignoredBy(gitPath) !== null) return evaluateOutsideIgnored(ctx, results, change, file);
    return escalate(file, 'unmapped', 'outside the project root', `unmapped change: ${file} is outside the project root; running all specs`);
  }
  const rel = gitPath.slice(ctx.prefix.length);

  const own = ownFileResult(ctx, yamls, change, rel);
  if (own !== null) return own;

  // 2. ignore globs, unless an explicit hint rescues the file; 3. global files.
  if (ctx.ignoredBy(rel) !== null) {
    const verdict = ignoreVerdict(ctx, change, rel);
    if (verdict !== null) return verdict;
  }
  const global = globalReason(ctx, rel);
  if (global !== null) return escalate(rel, 'global', global);

  return change.status !== 'D' ? evaluateLive(ctx, rel) : evaluateDeleted(ctx, results, gitPath, rel);
}
