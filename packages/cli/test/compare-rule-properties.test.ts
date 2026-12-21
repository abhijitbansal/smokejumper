import { fc, it } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import type { FindingRec, FlowRec, PageRec, RunRec } from '../src/compare/record';
import { compareRuns, type Comparison, type Problem } from '../src/compare/rule';
import { finding, flow, page, run } from './compare-fixture';

/**
 * The always/never rules of the comparison (plan finding 75, M11), over small worlds in which the outcome is known by construction:
 * three routes, two widths, three checks, two flows per route and the slow requests of `/a` in every band, method and gating. A run can
 * only find what it looked at, so a generated run keeps a finding only when its page passes and its check is there. The oracle
 * (`defectOf`, `progress`) is written apart from the rule: a defect is what a person would call one problem.
 *
 * The slow requests and the slow load are all on `/a`, so "fails now and failed nowhere then" is one fact here. A finding about a
 * page as a whole is judged for its own route (finding F1), which needs several routes with a slow load: `compare-rule-reports.test.ts`
 * has them, over reports that a run makes, with an oracle that reads what the generator put in and not the digest.
 */
/** a hole in the rule shows only when two runs share a finding and the third change takes away one of its pages: rare, so these properties run many times */
const MANY = 3000;
/** the properties of the lists run this often: each costs a millisecond */
const ENOUGH = 1000;
const ROUTES = ['/a', '/b', '/c'] as const;
const WIDTHS = [375, 1440] as const;
const CHECKS = ['console', 'a11y', 'perf'] as const;
const FLOW_IDS = ['f1', 'f2'] as const;

interface Template {
  id: string;
  source: string;
  route: string;
  viewports: number[];
  rule: string | null;
  measured: string | null;
  groupKey: string;
}

/** a console and an a11y finding on each route (the group key is the same on every route: it can move); the a11y one is seen at both widths */
const PLAIN: Template[] = (['console', 'a11y'] as const).flatMap((source) =>
  ROUTES.map((route) => ({ id: `${source}${route}`, source, route, viewports: source === 'console' ? [375] : [375, 1440], rule: null, measured: null, groupKey: `gk|${source}` })),
);

/** the slow requests of `/a` at 375: a band has its own group key, a request is told by its method and path, the page by `''` */
const slow = (rule: string, band: string, measured: string): Template => ({ id: `perf|${rule}|${band}|${measured}`, source: 'perf', route: '/a', viewports: [375], rule, measured, groupKey: `gk|perf|${rule}|${band}|${measured}` });
const BANDED: Template[] = [
  slow('slow-request', 'warn', 'GET /x'),
  slow('slow-request', 'fail', 'GET /x'),
  slow('slow-request', 'warn', 'POST /x'),
  slow('slow-api', 'api', 'GET /x'),
  slow('slow-load', 'warn', ''),
  slow('slow-load', 'fail', ''),
];
const TEMPLATES: Template[] = [...PLAIN, ...BANDED];

/** none, passed, stopped after one step, stopped after two, never started (skipped) */
const FLOW_STATES: ReadonlyArray<Partial<FlowRec> | null> = [null, { finished: true, reached: 3 }, { finished: false, reached: 1 }, { finished: false, reached: 2 }, { finished: false, reached: null }];
/** the same states, least far first: `RANK[state]` */
const RANK = [0, 4, 2, 3, 1];

interface Spec {
  pages: boolean[];
  checks: string[];
  present: boolean[];
  gating: boolean[];
  flows: number[];
}

const arbitrarySpec = fc.record({
  pages: fc.array(fc.boolean(), { minLength: ROUTES.length * WIDTHS.length, maxLength: ROUTES.length * WIDTHS.length }),
  checks: fc.subarray([...CHECKS]),
  present: fc.array(fc.boolean(), { minLength: TEMPLATES.length, maxLength: TEMPLATES.length }),
  gating: fc.array(fc.boolean(), { minLength: TEMPLATES.length, maxLength: TEMPLATES.length }),
  flows: fc.array(fc.nat(FLOW_STATES.length - 1), { minLength: ROUTES.length * FLOW_IDS.length, maxLength: ROUTES.length * FLOW_IDS.length }),
});

const pageIndex = (route: string, width: number): number => ROUTES.indexOf(route as (typeof ROUTES)[number]) * WIDTHS.length + WIDTHS.indexOf(width as (typeof WIDTHS)[number]);

const findingOf = (t: Template, gating: boolean): FindingRec =>
  finding({ id: t.id, fingerprint: `fp|${t.id}`, groupKey: t.groupKey, source: t.source, route: t.route, paths: [t.route], viewports: t.viewports, rule: t.rule, measured: t.measured, gating });

/**
 * The run of a spec. `keep` is the spec whose findings the run has: a run that looks at less (a page, a check, a flow taken away)
 * has the findings of the run it was made from, so that only what it looked at changes, never what it found.
 */
function build(spec: Spec, over: { capped?: { index: number; mark: string }; keep?: Spec } = {}): RunRec {
  const pages: PageRec[] = [];
  ROUTES.forEach((route) => WIDTHS.forEach((w) => {
    const index = pageIndex(route, w);
    if (spec.pages[index] === true) pages.push(page(route, w, over.capped?.index === index ? { capped: [over.capped.mark] } : {}));
  }));
  const flows: FlowRec[] = ROUTES.flatMap((route, r) => FLOW_IDS.flatMap((flowId, k) => {
    const state = FLOW_STATES[spec.flows[r * FLOW_IDS.length + k] as number];
    return state === null || state === undefined ? [] : [flow(route, 375, { flowId, ...state })];
  }));
  const source = over.keep ?? spec;
  const loaded = (t: Template): boolean => source.checks.includes(t.source) && t.viewports.every((w) => source.pages[pageIndex(t.route, w)] === true);
  const findings = TEMPLATES.flatMap((t, i) => (source.present[i] === true && loaded(t) ? [findingOf(t, source.gating[i] === true)] : []));
  return run({ pages, checks: spec.checks, flows, findings });
}

/** a run that looked at everything and has the findings `present` names */
const full = (spec: Spec): Spec => ({ ...spec, pages: spec.pages.map(() => true), checks: [...CHECKS], flows: spec.flows.map(() => 1) });

/** the defect a finding is, as a person tells it: the same request with another band is one defect; a group key is one defect on any route */
const FAMILY: Record<string, string> = { 'slow-api': 'slow-request' };
const defectOf = (f: FindingRec): string => (f.measured !== null ? `${FAMILY[f.rule ?? ''] ?? f.rule}|${f.measured}` : f.groupKey);
const defectsOf = (findings: readonly FindingRec[]): Set<string> => new Set(findings.map(defectOf));
const listed = (problems: readonly Problem[]): string[] => problems.map((p) => defectOf(p.findings[0] as FindingRec)).sort();

/** how far a flow got, as a number: never started -1, stopped at step n n, ran to its end more than any step */
const progress = (fl: FlowRec | undefined): number => (fl === undefined || fl.reached === null ? -1 : fl.finished ? Number.MAX_SAFE_INTEGER : fl.reached);

/** fixed and new, counted as findings and as problems: a problem of three routes hides one finding that was wrongly called fixed */
const totals = (c: Comparison): Record<'fixedFindings' | 'fixedProblems' | 'freshFindings' | 'freshProblems', number> => ({
  fixedFindings: c.before.filter((o) => o.result === 'fixed').length,
  fixedProblems: c.fixed.length,
  freshFindings: c.after.filter((o) => o.result === 'fresh').length,
  freshProblems: c.fresh.length,
});

const arbitraryTaking = fc.record({ kind: fc.constantFrom('page', 'width', 'check', 'flow', 'progress'), index: fc.nat(11) });

/**
 * Whether `now` looked where the finding `t` of `then` is: its check ran, its pages were loaded, and every flow of its route that
 * `then` started (all flows are at 375, a width of every finding) got at least as far.
 */
function lookedAgain(now: Spec, then: Spec, t: Template): boolean {
  const first = ROUTES.indexOf(t.route as (typeof ROUTES)[number]) * FLOW_IDS.length;
  const asFar = FLOW_IDS.every((_, k) => {
    const before = RANK[then.flows[first + k] as number] as number;
    return before < 2 || (RANK[now.flows[first + k] as number] as number) >= before;
  });
  return now.checks.includes(t.source) && t.viewports.every((w) => now.pages[pageIndex(t.route, w)] === true) && asFar;
}

/**
 * The defects of both runs that are lost, not "still there" (L10): nothing of them fails now, and a failing finding of the earlier run
 * is not in this one and was not looked for again. A slow request or load is never lost here: all of them are on `/a`, where any band
 * of it stands for the others.
 */
function lostThere(then: Spec, now: Spec, earlier: RunRec, later: RunRec): Set<string> {
  const lost = [...defectsOf(earlier.findings)].filter((defect) => {
    const [had, has] = [earlier.findings, later.findings].map((all) => all.filter((f) => defectOf(f) === defect)) as [FindingRec[], FindingRec[]];
    if (has.length === 0 || has.some((f) => f.gating || f.measured !== null)) return false;
    return had.some((f) => f.gating && !has.some((g) => g.id === f.id) && !lookedAgain(now, then, TEMPLATES.find((t) => t.id === f.id) as Template));
  });
  return new Set(lost);
}

/** `spec` without one page, one width, one check or one flow, or with one flow that got one step less far */
function without(spec: Spec, take: { kind: string; index: number }): Spec {
  const next: Spec = { ...spec, pages: [...spec.pages], checks: [...spec.checks], flows: [...spec.flows] };
  const slot = take.index % next.flows.length;
  if (take.kind === 'page') next.pages[take.index % next.pages.length] = false;
  if (take.kind === 'width') ROUTES.forEach((route) => (next.pages[pageIndex(route, WIDTHS[take.index % WIDTHS.length] as number)] = false));
  if (take.kind === 'check') next.checks = next.checks.filter((c) => c !== CHECKS[take.index % CHECKS.length]);
  if (take.kind === 'flow') next.flows[slot] = 0;
  if (take.kind === 'progress') next.flows[slot] = RANK.indexOf(Math.max(0, (RANK[next.flows[slot] as number] as number) - 1));
  return next;
}

describe('the comparison of two runs, over any run', () => {
  it.prop([arbitrarySpec, arbitrarySpec], { numRuns: ENOUGH })('every unsuppressed finding of the earlier run has exactly one result, none of them is also new, and every problem has one result', (a, b) => {
    const then = build(a);
    const now = build(b);
    const c = compareRuns(then, now);
    expect(c.before.map((o) => o.finding.id).sort()).toEqual(then.findings.map((f) => f.id).sort());
    const partner = new Set(c.before.flatMap((o) => (o.with === undefined ? [] : [o.with.id])));
    expect(c.after.filter((o) => partner.has(o.finding.id))).toEqual([]);
    for (const f of [...then.findings, ...now.findings]) expect(c.results.get(c.keyOf(f))).toBeDefined();
    const count = (result: string): number => [...c.results.values()].filter((r) => r === result).length;
    expect([c.fresh.length, c.fixed.length, c.still, c.nowIgnored, c.unseen, c.notCompared, c.notChecked]).toEqual(
      ['fresh', 'fixed', 'still', 'ignored', 'unseen', 'not-compared', 'not-checked'].map(count),
    );
  });

  it.prop([arbitrarySpec, arbitrarySpec], { numRuns: ENOUGH })('every problem is one defect, and the lists are the defects of the runs: only the earlier run is fixed or not checked, only this run is new or not seen, both is still', (a, b) => {
    const [then, now] = [build(a), build(b)];
    const c = compareRuns(then, now);
    const [earlier, later] = [defectsOf(then.findings), defectsOf(now.findings)];
    for (const p of [...c.fixed, ...c.fresh, ...c.nowGating]) expect(defectsOf(p.findings).size).toBe(1);
    const shared = [...earlier].filter((d) => later.has(d));
    const both = shared.length - lostThere(a, b, then, now).size;
    expect(c.still).toBe(both);
    expect(c.fixed.length + c.notChecked).toBe(earlier.size - both);
    expect(c.fresh.length + c.unseen).toBe(later.size - shared.length);
    expect(c.notCompared + c.nowIgnored).toBe(0);
  });

  it.prop([arbitrarySpec, arbitrarySpec], { numRuns: ENOUGH })('no problem is in two of the lists fixed, fresh and still', (a, b) => {
    const [then, now] = [build(a), build(b)];
    const c = compareRuns(then, now);
    const [fixed, fresh] = [listed(c.fixed), listed(c.fresh)];
    expect(new Set(fixed).size).toBe(fixed.length);
    expect(new Set(fresh).size).toBe(fresh.length);
    const [earlier, later] = [defectsOf(then.findings), defectsOf(now.findings)];
    for (const d of fixed) expect(later.has(d)).toBe(false);
    for (const d of fresh) expect(earlier.has(d)).toBe(false);
    expect(fixed.filter((d) => fresh.includes(d))).toEqual([]);
  });

  it.prop([arbitrarySpec, arbitrarySpec], { numRuns: ENOUGH })('a problem with an unsuppressed finding in this run is never fixed', (a, b) => {
    const [then, now] = [build(a), build(b)];
    const c = compareRuns(then, now);
    const nowDefects = defectsOf(now.findings);
    expect(listed(c.fixed).filter((d) => nowDefects.has(d))).toEqual([]);
    // a finding that moved to another route is gone as a finding, but its problem is not fixed
    for (const f of then.findings.filter((f) => nowDefects.has(defectOf(f)))) expect(c.results.get(c.keyOf(f))).not.toBe('fixed');
  });

  it.prop([arbitrarySpec, arbitrarySpec], { numRuns: ENOUGH })('a problem that fails the run now and failed nowhere then is always new, listed as failing now, not seen before or not compared', (a, b) => {
    const [then, now] = [build(a), build(b)];
    const c = compareRuns(then, now);
    const gatedThen = defectsOf(then.findings.filter((f) => f.gating));
    const failing = c.nowGating.map((p) => defectOf(p.findings[0] as FindingRec));
    const fresh = listed(c.fresh);
    for (const g of now.findings.filter((f) => f.gating && !gatedThen.has(defectOf(f)))) {
      const result = c.results.get(c.keyOf(g));
      expect(['fresh', 'still', 'unseen', 'not-compared']).toContain(result);
      if (result === 'still') expect(failing).toContain(defectOf(g));
      if (result === 'fresh') expect(fresh).toContain(defectOf(g));
    }
  });

  it.prop([arbitrarySpec, arbitrarySpec], { numRuns: ENOUGH })('a problem that fails now is never listed as failing now when it failed somewhere then', (a, b) => {
    const [then, now] = [build(a), build(b)];
    const gatedThen = defectsOf(then.findings.filter((f) => f.gating));
    for (const d of listed(compareRuns(then, now).nowGating)) expect(gatedThen.has(d)).toBe(false);
  });

  it.prop([arbitrarySpec], { numRuns: ENOUGH })('a run compared with itself has no change and nothing it did not look at', (spec) => {
    const same = build(spec);
    const c = compareRuns(same, same);
    expect([c.fresh, c.fixed, c.nowGating]).toEqual([[], [], []]);
    expect([c.nowIgnored, c.unseen, c.notCompared, c.notChecked]).toEqual([0, 0, 0, 0]);
    expect(c.still).toBe(defectsOf(same.findings).size);
  });

  it.prop([arbitrarySpec, arbitrarySpec], { numRuns: MANY })('a problem is fixed only when every flow that the earlier run started got at least as far in this run', (a, b) => {
    const [then, now] = [build(a), build(b)];
    const c = compareRuns(then, now);
    for (const p of c.fixed) {
      for (const f of p.findings) {
        for (const w of f.viewports) {
          for (const asked of then.flows.filter((fl) => fl.route === f.route && fl.viewport === w && fl.reached !== null)) {
            const got = now.flows.find((fl) => fl.route === f.route && fl.viewport === w && fl.flowId === asked.flowId);
            expect(progress(got)).toBeGreaterThanOrEqual(progress(asked));
          }
        }
      }
    }
  });

  it.prop([arbitrarySpec, arbitrarySpec, arbitraryTaking], { numRuns: MANY })('taking any page, width, check or flow away from this run, or a step from a flow, never raises fixed', (a, b, take) => {
    const then = build(a);
    const before = totals(compareRuns(then, build(b)));
    const after = totals(compareRuns(then, build(without(b, take), { keep: b })));
    expect(after.fixedFindings).toBeLessThanOrEqual(before.fixedFindings);
    expect(after.fixedProblems).toBeLessThanOrEqual(before.fixedProblems);
  });

  it.prop([arbitrarySpec, arbitrarySpec, arbitraryTaking], { numRuns: MANY })('taking any page, width, check or flow away from the earlier run, or a step from a flow, never raises new', (a, b, take) => {
    const now = build(b);
    const before = totals(compareRuns(build(a), now));
    const after = totals(compareRuns(build(without(a, take), { keep: a }), now));
    expect(after.freshFindings).toBeLessThanOrEqual(before.freshFindings);
    expect(after.freshProblems).toBeLessThanOrEqual(before.freshProblems);
  });

  it.prop([arbitrarySpec, arbitrarySpec], { numRuns: ENOUGH })('when both runs looked at everything, what is fixed from a to b is what is new from b to a', (a, b) => {
    const [first, second] = [build(full(a), { keep: a }), build(full(b), { keep: b })];
    const forward = compareRuns(first, second);
    const backward = compareRuns(second, first);
    expect(listed(forward.fixed)).toEqual(listed(backward.fresh));
    expect(listed(forward.fresh)).toEqual(listed(backward.fixed));
    expect([forward.notChecked, forward.unseen, forward.notCompared]).toEqual([0, 0, 0]);
  });

  it.prop([arbitrarySpec, arbitrarySpec, fc.nat(5), fc.constantFrom(...CHECKS), fc.boolean()], { numRuns: MANY })(
    'a capped mark on any page of either run never raises fixed or new',
    (a, b, index, mark, inEarlier) => {
      const capped = { index, mark };
      const before = totals(compareRuns(build(a), build(b)));
      const after = totals(compareRuns(build(a, inEarlier ? { capped } : {}), build(b, inEarlier ? {} : { capped })));
      expect(after.fixedFindings).toBeLessThanOrEqual(before.fixedFindings);
      expect(after.fixedProblems).toBeLessThanOrEqual(before.fixedProblems);
      expect(after.freshFindings).toBeLessThanOrEqual(before.freshFindings);
      expect(after.freshProblems).toBeLessThanOrEqual(before.freshProblems);
    },
  );
});
