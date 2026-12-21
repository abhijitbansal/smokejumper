import type { FindingRec, FlowRec, PageRec, RunRec } from './record';

/**
 * Why a run did not look for a finding (v0.4 design, section 4). `check`: the check was not on. `rule`: the rule was switched off
 * (by the config or by `--dev-server`). `page`: the route was not loaded at a path the finding was seen at, or the page was skipped,
 * did not answer 2xx or 3xx, had a `page` finding, or did not finish the check. `width`: the route was loaded, but not at every width
 * of the finding. `flow`: a flow of that route and width did not finish. `auth` and `http-access`: the two runs did not sign in
 * the same way.
 */
export type NotLooked = 'check' | 'rule' | 'page' | 'width' | 'flow' | 'auth' | 'http-access';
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
  /** route and width of the `page` findings: the page did not load as it should */
  pageFindings: Set<string>;
  /** the rules and checks marked `capped` on any page of the route */
  capped: Map<string, Set<string>>;
}

const indexes = new WeakMap<RunRec, RunIndex>();

function addTo<T>(map: Map<string, T[]>, k: string, value: T): void {
  const list = map.get(k);
  if (list === undefined) map.set(k, [value]);
  else list.push(value);
}

function buildIndex(run: RunRec): RunIndex {
  const index: RunIndex = { passes: new Map(), routes: new Set(), flows: new Map(), pageFindings: new Set(), capped: new Map() };
  for (const page of run.pages) {
    if (page.kind === 'page') {
      addTo(index.passes, key(page.route, page.viewport), page);
      index.routes.add(page.route);
    }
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
  return ruleIsOff(run, f) ? 'rule' : null;
}

/** A pass of the route at the width that was not skipped, answered 2xx or 3xx, had no `page` finding and finished the check. */
function loadedAt(index: RunIndex, f: FindingRec, viewport: number, seenAt: ReadonlySet<string>): boolean {
  if (index.pageFindings.has(key(f.route, viewport))) return false;
  const needsCheck = f.source !== 'flow' && f.source !== 'page';
  return (index.passes.get(key(f.route, viewport)) ?? []).some(
    (p) => seenAt.has(p.path) && !p.skipped && p.ok && !(needsCheck && p.unfinished.includes(f.source)),
  );
}

/** Whether the run had a flow of the route at the width that ran to its end; with `flowId`, that flow. */
export function finishedFlow(index: RunIndex, route: string, viewport: number, flowId: string | null): boolean {
  return (index.flows.get(key(route, viewport)) ?? []).some((fl) => fl.finished && (flowId === null || fl.flowId === flowId));
}

function widthProblem(index: RunIndex, f: FindingRec, viewport: number, seenAt: ReadonlySet<string>): NotLooked | null {
  if (loadedAt(index, f, viewport, seenAt)) return null;
  const atWidth = (index.passes.get(key(f.route, viewport)) ?? []).length > 0;
  return index.routes.has(f.route) && !atWidth ? 'width' : 'page';
}

/**
 * Whether `observer` looked for the finding `f` that `origin` has. One predicate for both directions: a finding is "fixed" when the
 * later run looked for what the earlier one found, and "new" when the earlier run looked for what the later one found (design,
 * section 4). It reads only what the two runs recorded, never the findings of `observer`:
 *
 * 1. the sign-in and the http access are the same in both runs;
 * 2. the check of the finding is in `looked.checks` and its rule is not in `rulesOff`;
 * 3. for every width of the finding, a page pass of the same route, at a path the finding was seen at, loaded as it should;
 * 4. where `origin` had a finished flow of that route and width, `observer` had one too; a `flow` finding needs its own flow.
 */
export function lookedFor(observer: RunRec, origin: RunRec, f: FindingRec): Looked {
  if (observer.crawlAuth !== origin.crawlAuth) return no('auth');
  if (observer.httpAccess !== origin.httpAccess) return no('http-access');
  const problem = checkProblem(observer, f);
  if (problem !== null) return no(problem);
  const index = indexOf(observer);
  const seenAt = new Set(f.paths);
  for (const w of f.viewports) {
    const why = widthProblem(index, f, w, seenAt);
    if (why !== null) return no(why);
    const hadFlow = finishedFlow(indexOf(origin), f.route, w, null);
    if (hadFlow && !finishedFlow(index, f.route, w, null)) return no('flow');
    if (f.source === 'flow' && !finishedFlow(index, f.route, w, f.flowId)) return no('flow');
  }
  return YES;
}

/**
 * Whether a list was cut for this finding in either run, so that its absence says nothing: the finding lists as many addresses as
 * the report keeps, an a11y cap dropped nodes of it, or a page of its route in either run names its rule or its check in `capped`.
 */
export function isCut(a: RunRec, b: RunRec, f: FindingRec): boolean {
  if (f.pathsCut || f.omitted) return true;
  return [a, b].some((run) => {
    const marks = indexOf(run).capped.get(f.route);
    return marks !== undefined && (marks.has(f.source) || (f.rule !== null && marks.has(f.rule)));
  });
}
