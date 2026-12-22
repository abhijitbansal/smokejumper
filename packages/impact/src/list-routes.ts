import { resolve } from 'node:path';
import { isDynamicRoute, routeMatches, type Spec } from '@smokejumper/spec';
import { listProjectFiles } from './graph';
import { adapterFor } from './impact';
import { type BasePath, readAstroBase, readNextBasePath } from './next-config';
import { createSpecMatcher, prefixBasePath, servingRoute, stripBasePath, trimSlash } from './routes';
import type { FrameworkAdapter } from './types';

export type RouteSource = 'adapter' | 'crawl' | 'spec';
/** `none`: the adapter cannot map pages; `partial`: some pages or the prefix are unknown; `full`: every page is listed. */
export type AdapterCoverage = 'full' | 'partial' | 'none';
export interface RouteRow {
  route: string;
  sources: RouteSource[];
  specId: string | null;
  dynamic: boolean;
}
export interface RouteListing {
  framework: string;
  adapterCoverage: AdapterCoverage;
  routes: RouteRow[];
  warnings: string[];
}

interface Row {
  route: string;
  /** The page route without the base path, for a row an adapter page made. */
  pageRoute: string | null;
  crawl: boolean;
  spec: boolean;
  specId: string | null;
}

const byRoute = (a: Row, b: Row): number => (a.route < b.route ? -1 : a.route > b.route ? 1 : 0);

function readBase(framework: string, projectRoot: string): BasePath {
  if (framework === 'nextjs-app') return readNextBasePath(projectRoot);
  if (framework === 'astro') return readAstroBase(projectRoot);
  return { basePath: '' };
}

/** True when `path` is the base path or below it (always true without a base path). */
function isUnderBase(path: string, basePath: string): boolean {
  return basePath === '' || path === basePath || path.startsWith(`${basePath}/`);
}

/** The rows by route, created on first use. */
function createRows() {
  const rows = new Map<string, Row>();
  const ordered = (): Row[] => [...rows.values()].sort(byRoute);
  const rowFor = (route: string): Row => {
    const found = rows.get(route);
    if (found !== undefined) return found;
    const row: Row = { route, pageRoute: null, crawl: false, spec: false, specId: null };
    rows.set(route, row);
    return row;
  };
  return { ordered, rowFor };
}
type Rows = ReturnType<typeof createRows>;

/** 1. Adapter rows: one per page file the adapter maps to a route, and the count of Pages Router files it does not. */
function addAdapterRows(rows: Rows, adapter: FrameworkAdapter, projectRoot: string, basePath: string): { pageRoutes: string[]; unroutable: number } {
  const pageRoutes: string[] = [];
  let unroutable = 0;
  for (const file of listProjectFiles(projectRoot)) {
    const route = adapter.routeOfPage(file);
    if (route !== null) {
      pageRoutes.push(route);
      rows.rowFor(prefixBasePath(route, basePath)).pageRoute = route;
    } else if (adapter.classify(file)?.kind === 'unroutable') {
      unroutable++;
    }
  }
  return { pageRoutes, unroutable };
}

/** 2. Crawled paths: the page that serves one, else the row with that route, else a new row. */
function addCrawledRows(rows: Rows, crawled: readonly string[], pageRoutes: readonly string[], basePath: string): void {
  for (const crawledPath of crawled) {
    const path = trimSlash(crawledPath);
    const serving = isUnderBase(path, basePath) ? servingRoute(stripBasePath(path, basePath), pageRoutes) : null;
    rows.rowFor(serving === null ? path : prefixBasePath(serving, basePath)).crawl = true;
  }
}

/**
 * 3. Specs in id order: the first row with the spec's route, an adapter row the matcher selects it for, or a new row for its route;
 * and every crawl-only row its pattern matches, so each crawled path a dynamic spec covers shows the spec.
 */
function addSpecRows(rows: Rows, specs: readonly Spec[], pageRoutes: readonly string[], basePath: string): void {
  const matcher = createSpecMatcher(specs, pageRoutes, basePath);
  for (const spec of [...specs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const specRoute = trimSlash(spec.frontmatter.route);
    const candidates = rows.ordered();
    const crawlOnly = candidates.filter((r) => r.pageRoute === null && r.crawl && routeMatches(specRoute, r.route));
    const row =
      candidates.find((r) => r.route === specRoute) ??
      candidates.find((r) => r.pageRoute !== null && matcher(r.pageRoute).includes(spec.id)) ??
      crawlOnly[0] ??
      rows.rowFor(specRoute);
    for (const covered of new Set([row, ...crawlOnly])) {
      covered.spec = true;
      covered.specId ??= spec.id;
    }
  }
}

const routeRowOf = (row: Row): RouteRow => {
  const sources: RouteSource[] = [];
  if (row.pageRoute !== null) sources.push('adapter');
  if (row.crawl) sources.push('crawl');
  if (row.spec) sources.push('spec');
  return { route: row.route, sources, specId: row.specId, dynamic: isDynamicRoute(row.route) };
};

/**
 * Lists the routes an app has, merged from three sources: the framework adapter (page files), a
 * crawl the caller ran (`crawled`, page paths as the browser sees them) and the specs. No browser
 * and no network here. Throws only for an unknown framework, as computeImpact does.
 */
export function listRoutes(opts: {
  projectRoot: string;
  framework: string;
  specs: readonly Spec[];
  crawled?: readonly string[];
}): RouteListing {
  const projectRoot = resolve(opts.projectRoot);
  const { adapter, warnings: adapterWarnings } = adapterFor(opts.framework, projectRoot);
  const warnings = [...adapterWarnings];
  const mapsRoutes = adapter.mapsRoutes ?? true;
  const base = readBase(opts.framework, projectRoot);
  const basePath = 'basePath' in base ? base.basePath : '';

  const rows = createRows();
  const { pageRoutes, unroutable } = mapsRoutes ? addAdapterRows(rows, adapter, projectRoot, basePath) : { pageRoutes: [], unroutable: 0 };
  addCrawledRows(rows, opts.crawled ?? [], pageRoutes, basePath);
  addSpecRows(rows, opts.specs, pageRoutes, basePath);

  const hasPageRouterFiles = unroutable > 0;
  if (hasPageRouterFiles) warnings.push(`Pages Router files are not listed (${unroutable}): read their routes from source`);
  if ('unknown' in base) warnings.push(`${base.unknown}: ${base.option} cannot be read as a string literal, so routes are listed without it`);

  const adapterCoverage: AdapterCoverage = !mapsRoutes ? 'none' : hasPageRouterFiles || 'unknown' in base ? 'partial' : 'full';
  return { framework: opts.framework, adapterCoverage, routes: rows.ordered().map(routeRowOf), warnings };
}
