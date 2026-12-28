// The routes, screen sizes, checks and rules that one run looked at and the other did not (D419).
import { UNREAD_LINKS, type AskedSpec } from '@smokejumper/core';
import { COPY, type CoverageCause, type CoverageChange } from '@smokejumper/report';
import { byText, changeOf } from './coverage-change';
import type { PageRec, RunRec } from './record';
import { storedGlobsMatcher } from './stored-globs';

/** The page passes of a run that were loaded and checked, neither refused nor redirected as expected (D571), by route. */
export function routesOf(run: RunRec): ReadonlyMap<string, readonly PageRec[]> {
  const out = new Map<string, PageRec[]>();
  for (const page of run.pages) {
    if (page.kind !== 'page' || page.skipped || page.refused || page.redirected) continue;
    const list = out.get(page.route);
    if (list === undefined) out.set(page.route, [page]);
    else list.push(page);
  }
  return out;
}

const specsByRoute = (run: RunRec): ReadonlyMap<string, readonly AskedSpec[]> => {
  const out = new Map<string, AskedSpec[]>();
  for (const spec of run.asked?.specs ?? []) {
    const list = out.get(spec.route);
    if (list === undefined) out.set(spec.route, [spec]);
    else list.push(spec);
  }
  return out;
};

/** What the causes of a route that `to` did not load are read from, made once for a pair of runs. */
interface Sides {
  from: RunRec;
  to: RunRec;
  fromSpecs: ReadonlyMap<string, readonly AskedSpec[]>;
  toSpecs: ReadonlyMap<string, readonly AskedSpec[]>;
  toIds: ReadonlySet<string>;
  /** the route `to` has for each spec id */
  toRoutes: ReadonlyMap<string, string>;
  toLoaded: ReadonlyMap<string, readonly PageRec[]>;
  skipped: ReadonlySet<string>;
  refused: ReadonlySet<string>;
  redirected: ReadonlySet<string>;
  named: (pathname: string) => boolean | undefined;
}

function sidesOf(from: RunRec, to: RunRec): Sides {
  return {
    from,
    to,
    fromSpecs: specsByRoute(from),
    toSpecs: specsByRoute(to),
    toIds: new Set((to.asked?.specs ?? []).map((s) => s.id)),
    toRoutes: new Map((to.asked?.specs ?? []).map((s) => [s.id, s.route] as const)),
    toLoaded: routesOf(to),
    skipped: new Set(to.pages.filter((p) => p.skipped).map((p) => p.route)),
    refused: new Set(to.pages.filter((p) => p.refused).map((p) => p.route)),
    redirected: new Set(to.pages.filter((p) => p.redirected).map((p) => p.route)),
    named: storedGlobsMatcher(to.excluded?.globs ?? []),
  };
}

function wasExcluded(sides: Sides, route: string, passes: readonly PageRec[]): boolean {
  const specs = sides.toSpecs.get(route) ?? [];
  if (specs.length > 0 && specs.every((s) => s.run === 'excluded')) return true;
  const { excluded } = sides.to;
  if (excluded === null) return false;
  return passes.every((pass) => {
    const pathname = pass.path.split('?')[0] as string;
    return excluded.paths.has(pathname) || sides.named(pathname) === true;
  });
}

function specGone(sides: Sides, route: string): boolean {
  const had = sides.fromSpecs.get(route) ?? [];
  return had.length > 0 && sides.to.asked?.more === 0 && had.every((s) => !sides.toIds.has(s.id));
}

/** Whether every spec of the route names another route now, and `to` loaded it: the page moved and its specs with it (D423). */
function movedAway(sides: Sides, route: string): boolean {
  const had = sides.fromSpecs.get(route) ?? [];
  const followed = (spec: AskedSpec): boolean => {
    const now = sides.toRoutes.get(spec.id);
    return now !== undefined && now !== route && sides.toLoaded.has(now);
  };
  return had.length > 0 && had.every(followed);
}

/** Why `to` did not load a route: the first that holds, in the order of the design. */
function causeOf(sides: Sides, route: string, passes: readonly PageRec[]): CoverageCause {
  const { to } = sides;
  const specs = sides.toSpecs.get(route) ?? [];
  if (wasExcluded(sides, route, passes)) return 'exclude';
  // a crawl finds a route by its links, so a deleted spec does not take the route away
  if (!to.crawl && specGone(sides, route)) return 'spec-gone';
  if (specs.length > 0 && specs.every((s) => s.run === 'not-chosen')) return 'not-chosen';
  if (sides.refused.has(route)) return 'refused';
  if (sides.redirected.has(route)) return 'redirected';
  // a crawl that could not read its links found no route by them: that says why, whether the run stopped there or not
  if (to.crawl && to.pages.some((p) => p.unfinished.includes(UNREAD_LINKS))) return 'unread-links';
  if (sides.skipped.has(route) || to.verdict === 'INCOMPLETE') return 'stopped';
  if (to.crawl && to.crawlCut) return 'page-limit';
  if (movedAway(sides, route)) return 'moved';
  // only two crawls can say that a crawl no longer finds a route (D423)
  return to.crawl && sides.from.crawl ? 'unknown' : 'not-run';
}

/** The routes that `from` loaded and `to` did not, by why. */
export function routeMoves(from: RunRec, to: RunRec): ReadonlyMap<CoverageCause, readonly string[]> {
  const loaded = routesOf(to);
  const sides = sidesOf(from, to);
  const out = new Map<CoverageCause, string[]>();
  for (const [route, passes] of routesOf(from)) {
    if (loaded.has(route)) continue;
    const cause = causeOf(sides, route, passes);
    const list = out.get(cause);
    if (list === undefined) out.set(cause, [route]);
    else list.push(route);
  }
  return out;
}

export interface Routes {
  changes: CoverageChange[];
  /** the routes only one run loaded: what their specs hold is told as the route, not again */
  moved: ReadonlySet<string>;
  /** why a route was gone or is new: the setting behind it is not told again */
  causes: ReadonlySet<CoverageCause>;
  /** the routes and paths of the routes an exclude took away: a glob that names one is not told again */
  excluded: readonly string[];
}

const namesOfRoutes = (run: RunRec, routes: readonly string[]): string[] => {
  const loaded = routesOf(run);
  return routes.flatMap((route) => [route, ...(loaded.get(route) ?? []).map((p) => p.path.split('?')[0] as string)]);
};

/**
 * What the routes of one cause do to the run. A site's links change on their own, so routes that a crawl no longer finds warn only
 * when the crawl found fewer routes than before (D423).
 */
function goneEffect(cause: CoverageCause, then: RunRec, now: RunRec): CoverageChange['effect'] {
  if (cause === 'not-chosen') return 'narrowed';
  return cause === 'unknown' && routesOf(now).size >= routesOf(then).size ? 'neutral' : 'less';
}

export function routeChanges(then: RunRec, now: RunRec): Routes {
  const [gone, back] = [routeMoves(then, now), routeMoves(now, then)];
  // the move of a spec is told as the spec: its old route is not one less that is checked, nor its new one one more
  const told = (moves: typeof gone): Array<[CoverageCause, readonly string[]]> => [...moves].filter(([cause]) => cause !== 'moved');
  const changes = told(gone).map(([cause, routes]) => changeOf({ effect: goneEffect(cause, then, now), kind: 'route', subject: '', cause }, routes));
  const added = told(back).flatMap(([, routes]) => routes);
  if (added.length > 0) changes.push(changeOf({ effect: 'more', kind: 'route', subject: '' }, added));
  return {
    changes,
    moved: new Set([...gone.values(), ...back.values()].flat()),
    causes: new Set([...gone.keys(), ...back.keys()]),
    excluded: [...new Set([...namesOfRoutes(then, gone.get('exclude') ?? []), ...namesOfRoutes(now, back.get('exclude') ?? [])])],
  };
}

const sizeName = (run: RunRec, width: number): string => {
  const name = COPY.sizes.name(width, run.screens);
  return name === null ? `${width} px` : `${name} (${width} px)`;
};

/** The widths at which `from` loaded a route that `to` also loaded, but not at that width. */
function lostWidths(from: RunRec, to: RunRec): { widths: ReadonlySet<number>; stopped: boolean } {
  const loaded = routesOf(to);
  const skipped = new Set(to.pages.filter((p) => p.skipped).map((p) => `${p.route}\u0000${p.viewport}`));
  const widths = new Set<number>();
  let stopped = true;
  for (const [route, passes] of routesOf(from)) {
    const have = loaded.get(route);
    if (have === undefined) continue;
    const at = new Set(have.map((p) => p.viewport));
    for (const pass of passes) {
      if (at.has(pass.viewport)) continue;
      widths.add(pass.viewport);
      stopped &&= skipped.has(`${route}\u0000${pass.viewport}`);
    }
  }
  return { widths, stopped };
}

export function sizeChanges(then: RunRec, now: RunRec): CoverageChange[] {
  const [lost, gained] = [lostWidths(then, now), lostWidths(now, then)];
  const names = (run: RunRec, widths: ReadonlySet<number>): string[] => [...widths].sort((a, b) => a - b).map((w) => sizeName(run, w));
  const out: CoverageChange[] = [];
  if (lost.widths.size > 0) {
    out.push(changeOf({ effect: 'less', kind: 'size', subject: '', ...(lost.stopped ? { cause: 'stopped' as const } : {}) }, names(then, lost.widths)));
  }
  if (gained.widths.size > 0) out.push(changeOf({ effect: 'more', kind: 'size', subject: '' }, names(now, gained.widths)));
  return out;
}

const without = (a: ReadonlySet<string>, b: ReadonlySet<string>): string[] => [...a].filter((x) => !b.has(x)).sort(byText);

/** Checks and rules, only between two runs that recorded what they looked for. `told`: the rules a flag already explains. */
export function lookedChanges(then: RunRec, now: RunRec, told: ReadonlySet<string>): CoverageChange[] {
  if (!then.recorded || !now.recorded) return [];
  const rules = (a: RunRec, b: RunRec): string[] => without(a.looked.rulesOff, b.looked.rulesOff).filter((rule) => !told.has(rule));
  const lists = [
    { effect: 'less', kind: 'check', names: without(then.looked.checks, now.looked.checks) },
    { effect: 'more', kind: 'check', names: without(now.looked.checks, then.looked.checks) },
    { effect: 'less', kind: 'rule', names: rules(now, then) },
    { effect: 'more', kind: 'rule', names: rules(then, now) },
  ] as const;
  return lists.filter((l) => l.names.length > 0).map((l) => changeOf({ effect: l.effect, kind: l.kind, subject: '' }, l.names));
}
