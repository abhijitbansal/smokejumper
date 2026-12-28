import { budgetsAsked, BUDGET_KEYS, failedPartGone, reachDiffers, signInAdded } from './asked-rule';
import { entriesDiffer, listOf } from './coverage-settings';
import { withoutQueries, type FindingRec, type FlowRec, type PageRec, type RunRec } from './record';
import { nowNamed } from './renames';
import { storedGlobsMatcher } from './stored-globs';

/**
 * Why a run did not look for a finding (v0.4 design, section 4). `check`: the check was not on. `rule`: the rule was switched off
 * (by the config or by `--dev-server`). `page`: the route was not loaded at a path the finding was seen at, or the page was skipped,
 * did not answer 2xx or 3xx, had a `page` finding, or did not finish the check. `width`: the route was loaded, but not at every width
 * of the finding. `flow`: a flow of that route and width did not get as far, or its pass did not finish the check. `auth` and
 * `http-access`: the two runs did not sign in the same way. `spec`: the run was not asked for it (D419): the budget is gone from
 * the spec of the route, or the step or expectation a flow failed at is gone from that flow. `spec-auth`: the spec of the route
 * signs in another way, or no more, or for the first time. `unchecked`: the address of a dead link was not checked (D600).
 */
export type NotLooked = 'check' | 'rule' | 'page' | 'width' | 'scheme' | 'flow' | 'spec' | 'spec-auth' | 'auth' | 'http-access' | 'unchecked';
export type Looked = { looked: true } | { looked: false; why: NotLooked };

const YES: Looked = { looked: true };
const no = (why: NotLooked): Looked => ({ looked: false, why });

const key = (route: string, viewport: number): string => `${route}\u0000${viewport}`;

/** What `lookedFor` asks of a run, by route and width, made once per run. */
interface RunIndex {
  /** page passes (`kind: page`) by route and width */
  passes: Map<string, PageRec[]>;
  routes: Set<string>;
  flows: Map<string, FlowRec[]>;
  /** the checks that did not finish on a flows pass (`kind: flows`), by route and width */
  flowUnfinished: Map<string, Set<string>>;
  /** route and width of the `page` findings: the page did not load as it should */
  pageFindings: Set<string>;
  /** the rules and checks marked `capped` on any page of the route */
  capped: Map<string, Set<string>>;
  /** the paths (no query) of the pages the run has an entry for and did not skip */
  visited: Set<string>;
  /** whether a glob of `run.excluded` names a path; undefined when that cannot be told */
  leftOutByGlob: (pathname: string) => boolean | undefined;
}

const indexes = new WeakMap<RunRec, RunIndex>();

function addTo<T>(map: Map<string, T[]>, k: string, value: T): void {
  const list = map.get(k);
  if (list === undefined) map.set(k, [value]);
  else list.push(value);
}

function addFlowPass(index: RunIndex, page: PageRec): void {
  const unfinished = index.flowUnfinished.get(key(page.route, page.viewport)) ?? new Set<string>();
  for (const check of page.unfinished) unfinished.add(check);
  index.flowUnfinished.set(key(page.route, page.viewport), unfinished);
}

function buildIndex(run: RunRec): RunIndex {
  const index: RunIndex = {
    passes: new Map(), routes: new Set(), flows: new Map(), flowUnfinished: new Map(), pageFindings: new Set(), capped: new Map(),
    visited: new Set(run.pages.filter((page) => !page.skipped).map((page) => withoutQueries(page.path))),
    leftOutByGlob: storedGlobsMatcher(run.excluded?.globs ?? []),
  };
  for (const page of run.pages) {
    if (page.kind === 'page') {
      addTo(index.passes, key(page.route, page.viewport), page);
      index.routes.add(page.route);
    } else if (!page.skipped) addFlowPass(index, page);
    if (page.capped.length === 0) continue;
    const marks = index.capped.get(page.route) ?? new Set<string>();
    for (const mark of page.capped) marks.add(mark);
    index.capped.set(page.route, marks);
  }
  for (const flow of run.flows) addTo(index.flows, key(flow.route, flow.viewport), flow);
  for (const f of run.findings) if (f.source === 'page') for (const w of f.viewports) index.pageFindings.add(key(f.route, w));
  return index;
}

/** The index of a run, made at its first use; a `RunRec` is never changed. */
export function indexOf(run: RunRec): RunIndex {
  let index = indexes.get(run);
  if (index === undefined) {
    index = buildIndex(run);
    indexes.set(run, index);
  }
  return index;
}

/** Whether `rulesOff` names the rule of the finding, or the part of the rule (`missing-headers:content-security-policy`). */
function ruleIsOff(run: RunRec, f: FindingRec): boolean {
  if (f.rule === null) return false;
  const off = run.looked.rulesOff;
  return off.has(f.rule) || (f.subject !== null && off.has(`${f.rule}:${f.subject}`));
}

/** `check` or `rule` when the run did not look for this kind of finding at all; null when it did. A `flow` or `page` finding has no check. */
function checkProblem(run: RunRec, f: FindingRec): NotLooked | null {
  if (f.source === 'flow' || f.source === 'page') return null;
  if (!run.looked.checks.has(f.source)) return 'check';
  if (ruleIsOff(run, f)) return 'rule';
  if (f.address === undefined) return null;
  // a cut list may hold the address
  return run.looked.uncheckedCut === true || run.looked.unchecked?.has(f.address) === true ? 'unchecked' : null;
}

/** `keyboard` presses Tab at the widest screen of a page only, so a run with a wider one did not look at this width. */
const notPressed = (run: RunRec, f: FindingRec, viewport: number): boolean =>
  f.source === 'keyboard' && run.pages.some((p) => p.route === f.route && p.kind === 'page' && p.viewport > viewport);

/**
 * A pass of the route at the width that was not skipped, answered 2xx or 3xx, had no `page` finding and finished the check. A pass
 * that redirected as its spec expects ran no check (D571); it did look at the landing, and the flows run where it sends.
 */
function loadedAt(index: RunIndex, f: FindingRec, viewport: number, seenAt: ReadonlySet<string>): boolean {
  if (index.pageFindings.has(key(f.route, viewport))) return false;
  const needsCheck = f.source !== 'flow' && f.source !== 'page';
  return (index.passes.get(key(f.route, viewport)) ?? []).some(
    (p) => p.dark === f.dark && seenAt.has(p.path) && !p.skipped && p.ok && !(needsCheck && (p.redirected || p.unfinished.includes(f.source))),
  );
}

function widthProblem(index: RunIndex, f: FindingRec, viewport: number, seenAt: ReadonlySet<string>): NotLooked | null {
  if (loadedAt(index, f, viewport, seenAt)) return null;
  const atWidth = index.passes.get(key(f.route, viewport)) ?? [];
  // a scheme the run did not check is not looked at, so that its findings are never "fixed" (D572)
  if (atWidth.length > 0 && !atWidth.some((p) => p.dark === f.dark)) return 'scheme';
  return index.routes.has(f.route) && atWidth.length === 0 ? 'width' : 'page';
}

/**
 * Whether every route a finding of the whole run is about was read again, at some width, by a page that the check read: not one
 * that redirected as its spec expects (no check ran), nor one with a `page` finding (it landed elsewhere or did not load). A
 * finding of dark alone needs a dark pass of each.
 */
function sharedRoutesLoaded(run: RunRec, f: FindingRec): boolean {
  const { pageFindings } = indexOf(run);
  const read = (p: PageRec) =>
    p.kind === 'page' && (f.dark === undefined || p.dark === true) && !p.skipped && p.ok && !p.redirected && !p.unfinished.includes(f.source) && !pageFindings.has(key(p.route, p.viewport));
  return (f.sharedRoutes ?? []).every((route) => run.pages.some((p) => p.route === route && read(p)));
}

/**
 * Whether `now` got at least as far in a flow as `then`: it started, it got through as many steps as `then` did, and it ran to its
 * end unless `then` stopped too (a step loop stops at the first step that fails, so the steps after it were never run). A flow that
 * ran to its end with fewer steps than `then` got through had steps taken away (D419). Both are the same flow of one route and width.
 */
export function gotAsFar(now: FlowRec | undefined, then: FlowRec): boolean {
  if (now === undefined || now.reached === null || now.reached < (then.reached ?? 0)) return false;
  return now.finished || !then.finished;
}

/**
 * `none`: the origin run started no flow of the route and width. `as-far`: the observer got as far in every one of them. `shorter`:
 * it ran to the end of each it fell short of, which now has fewer steps. `short`: it did not.
 */
type FlowsAsked = 'none' | 'as-far' | 'shorter' | 'short';

/** What can be found on the way of a flow: the listener checks of a flow pass, and the flow itself. The rest is found by the page pass alone. */
const FOUND_ON_THE_WAY: ReadonlySet<string> = new Set(['console', 'duplicate-requests', 'failed-requests', 'flow']);

const flowAsks = new WeakMap<RunRec, WeakMap<RunRec, Map<string, FlowsAsked>>>();

/** A flow is a spec and a flow id: two specs of one route can have a flow of one id. */
const flowOfSpec = (fl: FlowRec): string => `${fl.specId}\u0000${fl.flowId}`;

const namers = new WeakMap<RunRec, WeakMap<RunRec, ReturnType<typeof nowNamed>>>();

/** A flow of `origin` under the names `observer` gives it and its spec: a renamed one is the same flow (D423). Made once for each pair of runs. */
function namedIn(observer: RunRec, origin: RunRec): ReturnType<typeof nowNamed> {
  const byOrigin = namers.get(observer) ?? new WeakMap<RunRec, ReturnType<typeof nowNamed>>();
  namers.set(observer, byOrigin);
  const named = byOrigin.get(origin) ?? nowNamed(origin.asked, observer.asked);
  byOrigin.set(origin, named);
  return named;
}

/** The ids `observer` has for the flow that `origin` calls `flowId` on a route and width. */
function flowIdsIn(observer: RunRec, origin: RunRec, at: string, flowId: string | null): ReadonlySet<string | null> {
  const ids = (indexOf(origin).flows.get(at) ?? []).filter((fl) => fl.flowId === flowId).map((fl) => namedIn(observer, origin)(fl).flowId);
  return new Set(ids.length === 0 ? [flowId] : ids);
}

/** Every flow of the route and width that `origin` started, against the same flow in `observer`; made once for each pair of runs. */
function flowsAsked(observer: RunRec, origin: RunRec, route: string, viewport: number): FlowsAsked {
  const byOrigin = flowAsks.get(observer) ?? new WeakMap<RunRec, Map<string, FlowsAsked>>();
  flowAsks.set(observer, byOrigin);
  const cache = byOrigin.get(origin) ?? new Map<string, FlowsAsked>();
  byOrigin.set(origin, cache);
  const at = key(route, viewport);
  const known = cache.get(at);
  if (known !== undefined) return known;
  const asked = (indexOf(origin).flows.get(at) ?? []).filter((fl) => fl.reached !== null).map(namedIn(observer, origin));
  const have = new Map((indexOf(observer).flows.get(at) ?? []).map((fl) => [flowOfSpec(fl), fl] as const));
  const result = asked.length === 0 ? 'none' : howFar(asked, have);
  cache.set(at, result);
  return result;
}

function howFar(asked: readonly FlowRec[], have: ReadonlyMap<string, FlowRec>): FlowsAsked {
  const fellShort = asked.filter((fl) => !gotAsFar(have.get(flowOfSpec(fl)), fl));
  if (fellShort.length === 0) return 'as-far';
  return fellShort.every((fl) => have.get(flowOfSpec(fl))?.finished === true) ? 'shorter' : 'short';
}

/** Whether a flow of the finding's route and width stands in the way: one that `origin` started and `observer` did not get as far in, or a flows pass that did not finish the check. */
function flowProblem(observer: RunRec, origin: RunRec, f: FindingRec, viewport: number): boolean {
  const asked = flowsAsked(observer, origin, f.route, viewport);
  if (asked === 'short' || (asked === 'shorter' && FOUND_ON_THE_WAY.has(f.source))) return true;
  const index = indexOf(observer);
  // a finding names the file of its spec, not the id, so every flow of that id on the route and width must have finished: another spec's flow of the same id may be the one that failed
  const ids = flowIdsIn(observer, origin, key(f.route, viewport), f.flowId);
  const sameId = (index.flows.get(key(f.route, viewport)) ?? []).filter((fl) => ids.has(fl.flowId));
  const own = f.source === 'flow' && (sameId.length === 0 || !sameId.every((fl) => fl.finished));
  const needsCheck = f.source !== 'flow' && f.source !== 'page';
  return own || (asked !== 'none' && needsCheck && index.flowUnfinished.get(key(f.route, viewport))?.has(f.source) === true);
}

/** Whether the step or expectation a flow finding failed at is gone from the observer's flow (D419); read from the flows of the reports. */
function stepGone(observer: RunRec, f: FindingRec): boolean {
  if (f.failedAt.length === 0 || f.flowId === null) return false;
  const index = indexOf(observer);
  const flows = f.viewports.flatMap((w) => index.flows.get(key(f.route, w)) ?? []);
  return failedPartGone(flows, f.flowId, f.failedAt);
}

/** Whether the specs of the route that ran in the observer set no budget for a budget finding; false when the run does not say. */
function budgetGone(observer: RunRec, f: FindingRec): boolean {
  const budget = budgetKeyOf(f);
  return budget !== null && budgetsAsked(observer, f.route, budget)?.size === 0;
}

const budgetKeyOf = (f: FindingRec) => (f.source === 'perf' && f.rule !== null ? (BUDGET_KEYS[f.rule] ?? null) : null);

/**
 * Why the specs of the route did not ask the same of this finding in the two runs, or null. Another sign-in is another view of the
 * page, so it decides what every check finds there; a page that did not load or went to another site is what it is, signed in or
 * not. `crossOrigin` decides whether a request to another origin is counted (D423).
 */
function askedOtherwise(observer: RunRec, origin: RunRec, f: FindingRec): NotLooked | null {
  if (budgetGone(observer, f)) return 'spec';
  if ((f.source !== 'page' || f.landing) && reachDiffers(observer, origin, f.route, 'auth')) return 'spec-auth';
  return f.source === 'duplicate-requests' && f.otherOrigin && reachDiffers(observer, origin, f.route, 'crossOrigin') ? 'spec' : null;
}

/**
 * Whether a landing problem that is gone was repaired by the sign-in its spec has now: the finding itself asks for one. Only for
 * "fixed": a problem of a spec that signs in no longer is never "new" for it.
 */
export const repairedBySignIn = (then: RunRec, now: RunRec, f: FindingRec): boolean => f.landing && signInAdded(then, now, f.route);

/**
 * Whether the run left out, or may have left out, one path the finding was seen at or the page its broken link points to. A page
 * the run loaded was not left out, whatever a glob says of its path (a glob such as `/*` names `/` for a reader that is not exact).
 * Any other path is left out when a glob names it, or when the report does not say all that was left out: a glob that is cut or not
 * read, or (for a page, not for a link target, which has almost never an entry of its own) a list of paths that is cut.
 */
function pathLeftOut(run: RunRec, f: FindingRec, path: string, isLink: boolean): boolean {
  const { excluded } = run;
  if (excluded === null) return false;
  const index = indexOf(run);
  const pathname = withoutQueries(path);
  if (index.visited.has(pathname)) return false;
  if (excluded.paths.has(pathname)) return true;
  const named = index.leftOutByGlob(withoutQueries(f.fullPaths.get(path) ?? path));
  return named === true || named === undefined || (isLink ? !excluded.globsRead : excluded.partial);
}

/** Whether the run left out, or may have left out, a page the finding was seen at or the page its broken link points to (D412): the page was not asked for, so the finding's absence says nothing, even when another page of the route was loaded. */
export function wasLeftOut(run: RunRec, f: FindingRec): boolean {
  if (run.excluded === null) return false;
  return f.paths.some((path) => pathLeftOut(run, f, path, false)) || (f.linkPath !== null && pathLeftOut(run, f, f.linkPath, true));
}

/**
 * Whether `observer` looked for the finding `f` that `origin` has. One predicate for both directions: a finding is "fixed" when the
 * later run looked for what the earlier one found, and "new" when the earlier run looked for what the later one found (design,
 * section 4). It reads only what the two runs recorded, never the findings of `observer`:
 *
 * 1. the sign-in and the http access are the same in both runs;
 * 2. the check of the finding is in `looked.checks` and its rule is not in `rulesOff`;
 * 3. for every width of the finding, a page pass of the same route, at a path the finding was seen at, loaded as it should;
 * 4. for every flow of that route and width that `origin` started, `observer` ran the same flow at least as far (to its end, or
 *    to the same step or a later one), and its flows pass finished the check; a `flow` finding needs its own flow to have passed;
 * 5. `observer` was still asked for it (D419): the step or expectation a flow failed at is in its flow, and a budget is on the spec.
 */
export function lookedFor(observer: RunRec, origin: RunRec, f: FindingRec): Looked {
  if (observer.crawlAuth !== origin.crawlAuth) return no('auth');
  if (observer.httpAccess !== origin.httpAccess) return no('http-access');
  const problem = checkProblem(observer, f);
  if (problem !== null) return no(problem);
  if (wasLeftOut(observer, f)) return no('page');
  // before the flows: a flow that ran to its end without the step says why better than "it did not get as far"
  if (stepGone(observer, f)) return no('spec');
  const index = indexOf(observer);
  const seenAt = new Set(f.paths);
  for (const w of f.viewports) {
    const why = widthProblem(index, f, w, seenAt) ?? (notPressed(observer, f, w) ? 'width' : null);
    if (why !== null) return no(why);
    if (flowProblem(observer, origin, f, w)) return no('flow');
  }
  if (!sharedRoutesLoaded(observer, f)) return no('page');
  // last: a route that was not loaded says so first
  const why = askedOtherwise(observer, origin, f);
  return why === null ? YES : no(why);
}

/**
 * The settings of `perf.*` that decide whether a rule reports a finding, by rule: a limit that differs between two runs can make a
 * finding go or come with no change of the app. `perf.gateBudgets` is not here: it decides whether a finding fails the run, not
 * whether it is there. `slow-api` reads the limits of `slow-request` too, because it reports what `slow-request` does not.
 */
export const PERF_LIMITS: Readonly<Record<string, readonly string[]>> = {
  'oversized-image': ['perf.oversizedImageRatio', 'perf.oversizedImageMinKb'],
  'uncompressed-text': ['perf.uncompressedTextMinKb'],
  'large-js': ['perf.largeJsKb'],
  'heavy-page': ['perf.heavyPageKb'],
  'slow-api': ['perf.slowApiMs', 'perf.slowWarnMs', 'perf.slowFailMs', 'perf.longRequests'],
  'render-blocking': ['perf.renderBlockingCssKb'],
  'lazy-offscreen': ['perf.lazyImageMinKb'],
  'unused-js': ['perf.unusedJsPercent', 'perf.unusedJsMinKb'],
  'slow-load': ['perf.slowWarnMs', 'perf.slowFailMs'],
  // `slow-api` reports what `slow-request` does not, so a raised `perf.slowApiMs` can make a `slow-request` finding of the earlier run go too
  'slow-request': ['perf.slowApiMs', 'perf.slowWarnMs', 'perf.slowFailMs', 'perf.longRequests'],
};

/** The setting that names the origins of an API: a request to one is looked at as a request of the page, so the list decides which requests are findings. */
export const API_ORIGINS_SETTING = 'apiOrigins';
/**
 * Everything that reads `apiOrigins` (the files of `packages/checks/src` and `packages/core/src` that name it; a test lists them, so
 * that a new reader is looked at here):
 * - perf (`perf-audits.ts`): uncompressed-text, no-cache-static, slow-api, slow-request, and unused-js (a script of another
 *   site is left out, and a listed origin and its domain are the site's);
 * - security: `secret-in-url` (`security-content.ts` does not report a credential sent to a listed origin), and the response headers
 *   of a listed origin that `security.ts` reads, which are the facts of cookie-flags, open-cors and server-disclosure;
 * - the checks failed-requests, duplicate-requests (`counts`) and console (an exception from a listed origin gates, and a
 *   `console.error` written inside a frame of another site is left out unless its origin or domain is listed).
 * - layout: `empty` (`layout.ts` hears the data calls to a listed origin).
 * The files of `core` only hand the list on. The other rules and checks do not read it.
 */
const API_ORIGIN_PERF_RULES: ReadonlySet<string> = new Set(['uncompressed-text', 'no-cache-static', 'slow-api', 'slow-request', 'unused-js']);
const API_ORIGIN_SECURITY_RULES: ReadonlySet<string> = new Set(['secret-in-url', 'cookie-flags', 'open-cors', 'server-disclosure']);
const API_ORIGIN_SOURCES: ReadonlySet<string> = new Set(['failed-requests', 'duplicate-requests', 'console']);

/** Whether the list decides this finding: it reads the list, and is about another origin than the run's own (a request to the page's own origin is judged the same whatever the list holds). */
function readsApiOrigins(f: FindingRec): boolean {
  // it names the paths of its calls without their origin, so any other list may be why it came or went
  if (f.source === 'layout' && f.rule === 'empty') return true;
  if (!f.otherOrigin) return false;
  if (API_ORIGIN_SOURCES.has(f.source)) return true;
  if (f.rule === null) return false;
  return (f.source === 'perf' && API_ORIGIN_PERF_RULES.has(f.rule)) || (f.source === 'security' && API_ORIGIN_SECURITY_RULES.has(f.rule));
}

/**
 * The settings of the config that can make a finding go or come with no change of the app: the limits of its perf rule, `apiOrigins`
 * for a finding about another origin that reads it, and `loginPaths` for a page that landed somewhere else: a sign-in page that is
 * no longer named is checked as if it were the page (D423).
 */
export function decidingSettings(f: FindingRec): readonly string[] {
  if (f.landing) return [LOGIN_PATHS_SETTING];
  const limits = f.source === 'perf' && f.rule !== null ? (PERF_LIMITS[f.rule] ?? []) : [];
  return readsApiOrigins(f) ? [...limits, API_ORIGINS_SETTING] : limits;
}

/**
 * Whether the budget of a budget finding cannot be held against the other run: one of the two recorded no specs for the route, or
 * both set it and to another value. A budget that one run does not set at all is not this case: `lookedFor` says `spec` for it.
 */
function budgetsDiffer(a: RunRec, b: RunRec, f: FindingRec, budget: NonNullable<ReturnType<typeof budgetKeyOf>>): boolean {
  const [x, y] = [budgetsAsked(a, f.route, budget), budgetsAsked(b, f.route, budget)];
  if (x === null || y === null) return true;
  return x.size > 0 && y.size > 0 && (x.size !== y.size || [...x].some((value) => !y.has(value)));
}

const LOGIN_PATHS_SETTING = 'loginPaths';

/**
 * Whether `origin`, the run that has a landing problem, had a login path that `observer` has not, or a list that cannot tell. Only
 * such a path can hide the problem: a path that `observer` added can only make it stricter (D423).
 */
function loginPathLost(observer: RunRec, origin: RunRec): boolean {
  const [had, has] = [origin.settings?.get(LOGIN_PATHS_SETTING), observer.settings?.get(LOGIN_PATHS_SETTING)];
  if (had === undefined || has === undefined || (had === has && !entriesDiffer(observer, origin, LOGIN_PATHS_SETTING))) return false;
  const [before, after] = [listOf(origin, LOGIN_PATHS_SETTING), listOf(observer, LOGIN_PATHS_SETTING)];
  if (before === null || after === null || !before.complete) return true;
  const kept = new Set(after.items);
  return before.items.some((path) => !kept.has(path));
}

/**
 * Whether one run stored no settings or no specs, so that nothing says whether the login paths, the sign-in or what counts as a
 * duplicate request were the same: a landing or a request to another origin that is gone is then not "fixed" (D423).
 */
export function unrecorded(a: RunRec, b: RunRec, f: FindingRec): boolean {
  if (!f.landing && !(f.source === 'duplicate-requests' && f.otherOrigin)) return false;
  return (a.settings === null) !== (b.settings === null) || (a.asked === null) !== (b.asked === null);
}

/**
 * Whether a setting that can hide or show a finding differs between the runs: the limits of a perf rule, `apiOrigins` for a finding
 * about a request, and a login path that `origin` had and `observer` has not. Only a setting that both runs recorded counts. A
 * budget rule has no setting: a spec carries the budget, which `run.asked` records (`budgetsDiffer`).
 */
function limitsDiffer(observer: RunRec, origin: RunRec, f: FindingRec): boolean {
  const budget = budgetKeyOf(f);
  if (budget !== null) return budgetsDiffer(observer, origin, f, budget);
  if (f.landing) return loginPathLost(observer, origin);
  const [x, y] = [observer.settings, origin.settings];
  if (x === null || y === null) return false;
  return decidingSettings(f).some((setting) => {
    const [then, now] = [x.get(setting), y.get(setting)];
    return then !== undefined && now !== undefined && (then !== now || entriesDiffer(observer, origin, setting));
  });
}

/**
 * Whether a list was cut for this finding in either run, or a limit that can hide it differs, so that its absence says nothing: the
 * finding lists as many addresses as the report keeps, an a11y cap dropped nodes of it, a page of its route in either run names its
 * rule or its check in `capped`, or a setting that decides it differs (`limitsDiffer`). `origin` is the run that has `f`.
 */
export function isCut(observer: RunRec, origin: RunRec, f: FindingRec): boolean {
  if (f.pathsCut || f.omitted || limitsDiffer(observer, origin, f)) return true;
  return [observer, origin].some((run) => {
    const marks = indexOf(run).capped.get(f.route);
    return marks !== undefined && (marks.has(f.source) || (f.rule !== null && marks.has(f.rule)));
  });
}
