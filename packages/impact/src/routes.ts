import { routeMatches, type Spec } from '@smokejumper/spec';

export function trimSlash(route: string): string {
  return route.length > 1 ? route.replace(/\/+$/, '') || '/' : route;
}

// Next.js matches static segments before dynamic ones, then catch-all, then optional catch-all.
function rank(segment: string): number {
  if (/^\[\[\.\.\.[^\]]+\]\]$/.test(segment)) return 3;
  if (/^\[\.\.\.[^\]]+\]$/.test(segment)) return 2;
  if (/^\[[^\]]+\]$/.test(segment)) return 1;
  return 0;
}

function specificity(route: string): number[] {
  return route
    .split('/')
    .filter((s) => s !== '' && !/^\(.*\)$/.test(s))
    .map(rank);
}

function moreSpecific(a: string, b: string): boolean {
  const ka = specificity(a);
  const kb = specificity(b);
  for (let i = 0; i < Math.min(ka.length, kb.length); i++) {
    if (ka[i] !== kb[i]) return (ka[i] ?? 0) < (kb[i] ?? 0);
  }
  return ka.length < kb.length;
}

/** The page route (pattern) that Next.js would serve `path` from: the most specific one that matches. */
export function servingRoute(path: string, pageRoutes: readonly string[]): string | null {
  let best: string | null = null;
  for (const pattern of pageRoutes) {
    if (routeMatches(pattern, path) && (best === null || moreSpecific(pattern, best))) best = pattern;
  }
  return best;
}

/**
 * A page route as the browser sees it: the inverse of `stripBasePath` (`/about` becomes
 * `/docs/about`, `/` becomes `/docs`). The routes reported as new are for people and for draft
 * specs, which visit them, so they carry the prefix.
 */
export function prefixBasePath(route: string, basePath: string): string {
  if (basePath === '') return route;
  return route === '/' ? basePath : `${basePath}${route}`;
}

/**
 * A route as the page files see it: the Next.js `basePath` removed from a route the browser
 * sees (`/docs/about` becomes `/about`, `/docs` becomes `/`). A route outside the basePath, or one
 * that only starts with the same letters (`/docsify`), is returned as it is.
 */
export function stripBasePath(route: string, basePath: string): string {
  if (basePath === '') return route;
  if (route === basePath) return '/';
  return route.startsWith(`${basePath}/`) ? route.slice(basePath.length) : route;
}

/**
 * Returns a function from a page route to the ids of the specs it selects. A spec is selected when
 * its route equals the page route (trailing slash ignored), when its route pattern matches the page
 * route (`routeMatches`), or when its route is a path the page serves, such as `/blog/hello` for
 * the page `/blog/[...slug]` (and no more specific page serves it). With a Next.js `basePath`, the
 * spec routes are the ones the browser sees, so the basePath is stripped from each before matching.
 */
export function createSpecMatcher(
  specs: readonly Spec[],
  pageRoutes: readonly string[],
  basePath = '',
): (route: string) => string[] {
  const served = new Map<string, string | null>();
  const servedBy = (specRoute: string): string | null => {
    if (!served.has(specRoute)) served.set(specRoute, servingRoute(specRoute, pageRoutes));
    return served.get(specRoute) ?? null;
  };
  return (route) => {
    const target = trimSlash(route);
    return specs
      .filter((spec) => {
        const specRoute = stripBasePath(trimSlash(spec.frontmatter.route), basePath);
        return specRoute === target || routeMatches(specRoute, target) || servedBy(specRoute) === target;
      })
      .map((spec) => spec.id);
  };
}

export function selectSpecsForRoute(
  route: string,
  specs: readonly Spec[],
  pageRoutes: readonly string[],
  basePath = '',
): string[] {
  return createSpecMatcher(specs, pageRoutes, basePath)(route);
}
