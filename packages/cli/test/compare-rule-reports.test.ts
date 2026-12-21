import { fc, it } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import type { Comparison } from '../src/compare/rule';
import { built, compareBuilt, NOW, THEN, type BuiltPage, type BuiltRequest } from './compare-built';

/**
 * The comparison of two runs over reports that a run makes: the real perf audits, `buildReport`, the digest. The oracle is written
 * apart from the rule and apart from the digest: it reads what the generator put in (which page was loaded, what took how long),
 * never `measured` or a group key. Three routes, two widths, three requests (one of them with an id in its path that is another id on
 * every page), so that a request that moves to another route, an id that changes and two specs that share a flow id can all happen.
 */
const NUMBER_OF_RUNS = 1500;
const ROUTES = ['/a', '/b', '/c'] as const;
const WIDTHS = [375, 1440] as const;
const LOAD = [100, 6000, 12000] as const;
const SLOW = [0, 2000, 6000, 12000] as const;
const WARN_AT = 5000;
const FAIL_AT = 10000;
const PLACES = ROUTES.length * WIDTHS.length;

interface Spec {
  /** a page of the route at a width is loaded */
  loaded: boolean[];
  /** the time to load of a route at 375: an index of LOAD */
  load: number[];
  /** for each page and each of the three requests, how slow it was: an index of SLOW, 0 for not slow */
  slow: number[];
  /** the number of the run, so that the ids in the paths differ from run to run */
  salt: number;
}

const spec = fc.record({
  loaded: fc.array(fc.boolean(), { minLength: PLACES, maxLength: PLACES }),
  load: fc.array(fc.nat(LOAD.length - 1), { minLength: ROUTES.length, maxLength: ROUTES.length }),
  slow: fc.array(fc.nat(SLOW.length - 1), { minLength: PLACES * 3, maxLength: PLACES * 3 }),
  salt: fc.nat(50),
});

const placeOf = (route: string, w: number): number => ROUTES.indexOf(route as (typeof ROUTES)[number]) * WIDTHS.length + WIDTHS.indexOf(w as (typeof WIDTHS)[number]);

/** a uuid that is another one on each page of each run */
const uuid = (salt: number, place: number): string => `${(0xaaaa0000 + salt * 16 + place).toString(16)}-1111-4111-8111-111111111111`;

/** the requests of a page: `GET /api/s`, `POST /api/s` and `GET /api/orders/<uuid>` */
function requestsOf(s: Spec, place: number): BuiltRequest[] {
  const ms = (k: number) => SLOW[s.slow[place * 3 + k] as number] as number;
  const all: BuiltRequest[] = [
    { url: '/api/s', ms: ms(0) },
    { url: '/api/s', ms: ms(1), method: 'POST' },
    { url: `/api/orders/${uuid(s.salt, place)}`, ms: ms(2) },
  ];
  return all.filter((r) => r.ms > 0);
}

/** the run of a spec, as a run writes it: the page at 375 has the time to load of its route */
function runOf(id: string, s: Spec) {
  const pages: BuiltPage[] = [];
  for (const route of ROUTES) {
    for (const w of WIDTHS) {
      const place = placeOf(route, w);
      if (s.loaded[place] !== true) continue;
      pages.push({ route, w, reqs: requestsOf(s, place), ...(w === 375 ? { loadMs: LOAD[s.load[ROUTES.indexOf(route)] as number] as number } : {}) });
    }
  }
  return built(id, pages);
}

// The oracle: a request is a defect by its method and path (an id of the path is no part of it), whatever the page.

const REQUESTS = ['GET /api/s', 'POST /api/s', 'GET /api/orders/:id'] as const;

interface Seen {
  places: Set<number>;
  fails: boolean;
}

function requestsSeen(s: Spec, name: string): Seen {
  const k = REQUESTS.indexOf(name as (typeof REQUESTS)[number]);
  const places = new Set<number>();
  let fails = false;
  for (let place = 0; place < PLACES; place++) {
    const ms = SLOW[s.slow[place * 3 + k] as number] as number;
    if (s.loaded[place] !== true || ms === 0) continue;
    places.add(place);
    fails = fails || ms >= FAIL_AT;
  }
  return { places, fails };
}

const placesOfRoute = (s: Spec, route: string): number[] => WIDTHS.map((w) => placeOf(route, w)).filter((p) => s.loaded[p] === true);
const loadedAll = (s: Spec, places: Iterable<number>): boolean => [...places].every((p) => s.loaded[p] === true);

interface Expected {
  fixed: number;
  fresh: number;
  still: number;
  notChecked: number;
  unseen: number;
  /** the problems that are listed as failing now, by what they are: `GET /api/s` or `load /a` for a page */
  failsNow: string[];
}

const empty = (): Expected => ({ fixed: 0, fresh: 0, still: 0, notChecked: 0, unseen: 0, failsNow: [] });

/**
 * A request that failed a route and fails nothing now is lost, not "still there", when that route has no slow request of it now and a
 * width it failed at was not loaded: nothing says it is gone there, and it is no longer seen to fail anywhere (L10).
 */
function lostRequest(then: Spec, now: Spec, name: string): boolean {
  const k = REQUESTS.indexOf(name as (typeof REQUESTS)[number]);
  const slowIn = (s: Spec, place: number): number => (s.loaded[place] === true ? (SLOW[s.slow[place * 3 + k] as number] as number) : 0);
  if (requestsSeen(now, name).fails) return false;
  return ROUTES.some((route) => {
    const places = WIDTHS.map((w) => placeOf(route, w));
    const failed = places.filter((p) => slowIn(then, p) >= FAIL_AT);
    return places.every((p) => slowIn(now, p) === 0) && failed.some((p) => now.loaded[p] !== true);
  });
}

/** a request is one problem on all pages: still when it is slow somewhere in both runs, and it fails now when it did not fail anywhere then */
function expectedRequests(then: Spec, now: Spec, into: Expected): void {
  for (const name of REQUESTS) {
    const [a, b] = [requestsSeen(then, name), requestsSeen(now, name)];
    if (a.places.size > 0 && b.places.size > 0) {
      if (lostRequest(then, now, name)) into.notChecked++;
      else into.still++;
      if (b.fails && !a.fails) into.failsNow.push(name);
    } else if (a.places.size > 0) {
      if (loadedAll(now, a.places)) into.fixed++;
      else into.notChecked++;
    } else if (b.places.size > 0) {
      if (loadedAll(then, b.places)) into.fresh++;
      else into.unseen++;
    }
  }
}

type Band = 'none' | 'ok' | 'warn' | 'fail';
/** the band of the page at 375 of a route: the page that was not loaded has none */
function bandOf(s: Spec, route: string): Band {
  if (s.loaded[placeOf(route, 375)] !== true) return 'none';
  const ms = LOAD[s.load[ROUTES.indexOf(route as (typeof ROUTES)[number])] as number] as number;
  return ms >= FAIL_AT ? 'fail' : ms >= WARN_AT ? 'warn' : 'ok';
}

/**
 * The slow loads of the site are the problems of the Findings tab: one for the warnings and one for the failures. A route that went
 * from one band to the other joins the two. A page that newly fails is listed for its own route: when the page did not fail then and
 * the earlier run loaded it, however much other pages failed then, and also when the problem as a whole is only "not seen before"
 * because the earlier run did not load another page that fails now.
 */
function expectedLoads(then: Spec, now: Spec, into: Expected): void {
  const joined = ROUTES.some((r) => {
    const [a, b] = [bandOf(then, r), bandOf(now, r)];
    return (a === 'warn' && b === 'fail') || (a === 'fail' && b === 'warn');
  });
  const problems: Band[][] = joined ? [['warn', 'fail']] : [['warn'], ['fail']];
  for (const bands of problems) {
    const thenRoutes = ROUTES.filter((r) => bands.includes(bandOf(then, r)));
    const nowRoutes = ROUTES.filter((r) => bands.includes(bandOf(now, r)));
    if (thenRoutes.length > 0 && nowRoutes.length > 0) {
      // no page of it fails now, and a page that failed then was not loaded: lost there, not "still there" (L10)
      const lost = !nowRoutes.some((r) => bandOf(now, r) === 'fail') && thenRoutes.some((r) => bandOf(then, r) === 'fail' && bandOf(now, r) === 'none');
      if (lost) into.notChecked++;
      else into.still++;
      for (const r of nowRoutes) if (bandOf(now, r) === 'fail' && bandOf(then, r) !== 'fail' && bandOf(then, r) !== 'none') into.failsNow.push(`load ${r}`);
    } else if (thenRoutes.length > 0) {
      if (thenRoutes.every((r) => bandOf(now, r) !== 'none')) into.fixed++;
      else into.notChecked++;
    } else if (nowRoutes.length > 0) {
      if (nowRoutes.every((r) => bandOf(then, r) !== 'none')) into.fresh++;
      else {
        // not seen before as a problem, but a page that fails now where the earlier run loaded it did not fail then
        into.unseen++;
        for (const r of nowRoutes) if (bandOf(now, r) === 'fail' && bandOf(then, r) !== 'none') into.failsNow.push(`load ${r}`);
      }
    }
  }
}

const expectedOf = (then: Spec, now: Spec): Expected => {
  const e = empty();
  expectedRequests(then, now, e);
  expectedLoads(then, now, e);
  e.failsNow.sort();
  return e;
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
/** what a listed finding is, read from its message and route: `GET /api/s`, `load /a` */
function nameOf(f: { rule: string | null; route: string; message: string }): string {
  if (f.rule === 'slow-load') return `load ${f.route}`;
  return (f.message.split(' took ')[0] as string).replace(UUID, ':id');
}

const actualOf = (c: Comparison): Expected => ({
  fixed: c.fixed.length,
  fresh: c.fresh.length,
  still: c.still,
  notChecked: c.notChecked,
  unseen: c.unseen,
  failsNow: c.nowGating.flatMap((p) => [...new Set(p.findings.map(nameOf))]).sort(),
});

describe('the comparison of two runs made from reports, over any pages, requests and times to load', () => {
  it.prop([spec, spec], { numRuns: NUMBER_OF_RUNS })('a run made from two specs is read as the oracle reads them: fixed, new, still, not checked, not seen and failing now', (a, b) => {
    const c = compareBuilt(runOf(THEN, a), runOf(NOW, b));
    expect(actualOf(c)).toEqual(expectedOf(a, b));
  });

  it.prop([spec], { numRuns: NUMBER_OF_RUNS })('a run compared with itself changes nothing, though every page of it is slow in another way', (s) => {
    const c = compareBuilt(runOf(THEN, s), runOf(NOW, s));
    expect(actualOf(c)).toMatchObject({ fixed: 0, fresh: 0, notChecked: 0, unseen: 0, failsNow: [] });
  });

  it.prop([spec], { numRuns: NUMBER_OF_RUNS })('the same pages and requests with other ids in the paths change nothing', (s) => {
    const [x, y] = [{ ...s, salt: 1 }, { ...s, salt: 2 }];
    expect(actualOf(compareBuilt(runOf(THEN, x), runOf(NOW, y)))).toEqual(actualOf(compareBuilt(runOf(THEN, x), runOf(NOW, x))));
  });

  it('control of the oracle: every page loaded and nothing slow in either run gives nothing', () => {
    const quiet: Spec = { loaded: Array(PLACES).fill(true), load: Array(ROUTES.length).fill(0), slow: Array(PLACES * 3).fill(0), salt: 0 };
    expect(expectedOf(quiet, quiet)).toEqual(empty());
    expect(actualOf(compareBuilt(runOf(THEN, quiet), runOf(NOW, quiet)))).toEqual(empty());
  });

  it('control of the oracle: a request slow on /a then and on /b now is one problem that is still there, and failing now', () => {
    const quiet: Spec = { loaded: Array(PLACES).fill(true), load: Array(ROUTES.length).fill(0), slow: Array(PLACES * 3).fill(0), salt: 0 };
    const slowAt = (route: string, level: number): Spec => ({ ...quiet, slow: quiet.slow.map((v, i) => (i === placeOf(route, 375) * 3 ? level : v)) });
    const [a, b] = [slowAt('/a', 2), slowAt('/b', 3)];
    expect(expectedOf(a, b)).toEqual({ ...empty(), still: 1, failsNow: ['GET /api/s'] });
    expect(actualOf(compareBuilt(runOf(THEN, a), runOf(NOW, b)))).toEqual({ ...empty(), still: 1, failsNow: ['GET /api/s'] });
  });
});
