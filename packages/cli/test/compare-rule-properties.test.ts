import { fc, it } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import type { FindingRec, FlowRec, PageRec, RunRec } from '../src/compare/record';
import { compareRuns } from '../src/compare/rule';
import { finding, flow, page, run } from './compare-fixture';

/**
 * The always/never rules of the comparison (plan finding 75), over small worlds in which the outcome is known by construction: three
 * routes, two widths, two checks and one flow per route. A run can only find what it looked at, so a generated run keeps a
 * finding only when its page passes, its check and its flow are there.
 */
/** a hole in the rule shows only when two runs share a finding and the third change takes away one of its pages: rare, so these properties run many times */
const MANY = 3000;
const ROUTES = ['/a', '/b', '/c'] as const;
const WIDTHS = [375, 1440] as const;
const CHECKS = ['console', 'a11y'] as const;

/** one finding for each check and route; the second check's is seen at both widths */
const TEMPLATES: ReadonlyArray<{ source: string; route: string; viewports: number[] }> = CHECKS.flatMap((source, i) =>
  ROUTES.map((route) => ({ source, route, viewports: i === 0 ? [375] : [375, 1440] })),
);

interface Spec {
  pages: boolean[];
  checks: string[];
  present: boolean[];
  flows: boolean[];
}

const arbitrarySpec = fc.record({
  pages: fc.array(fc.boolean(), { minLength: ROUTES.length * WIDTHS.length, maxLength: ROUTES.length * WIDTHS.length }),
  checks: fc.subarray([...CHECKS]),
  present: fc.array(fc.boolean(), { minLength: TEMPLATES.length, maxLength: TEMPLATES.length }),
  flows: fc.array(fc.boolean(), { minLength: ROUTES.length, maxLength: ROUTES.length }),
});

const pageIndex = (route: string, width: number): number => ROUTES.indexOf(route as (typeof ROUTES)[number]) * WIDTHS.length + WIDTHS.indexOf(width as (typeof WIDTHS)[number]);

const findingOf = (t: (typeof TEMPLATES)[number]): FindingRec =>
  finding({ id: `${t.source}${t.route}`, fingerprint: `fp|${t.source}|${t.route}`, groupKey: `gk|${t.source}`, source: t.source, route: t.route, paths: [t.route], viewports: t.viewports });

function build(spec: Spec, over: { capped?: { index: number; mark: string } } = {}): RunRec {
  const pages: PageRec[] = [];
  ROUTES.forEach((route) => WIDTHS.forEach((w) => {
    const index = pageIndex(route, w);
    if (spec.pages[index] === true) pages.push(page(route, w, over.capped?.index === index ? { capped: [over.capped.mark] } : {}));
  }));
  const flows: FlowRec[] = ROUTES.flatMap((route, i) => (spec.flows[i] === true ? [flow(route, 375)] : []));
  const loaded = (t: (typeof TEMPLATES)[number]): boolean => spec.checks.includes(t.source) && t.viewports.every((w) => spec.pages[pageIndex(t.route, w)] === true);
  const findings = TEMPLATES.filter((t, i) => spec.present[i] === true && loaded(t)).map(findingOf);
  return run({ pages, checks: spec.checks, flows, findings });
}

/** a run that looked at everything and has the findings `present` names */
const full = (spec: Spec): Spec => ({ ...spec, pages: spec.pages.map(() => true), checks: [...CHECKS], flows: spec.flows.map(() => true) });

/** fixed and new, counted as findings and as problems: a problem of three routes hides one finding that was wrongly called fixed */
const totals = (c: ReturnType<typeof compareRuns>): Record<'fixedFindings' | 'fixedProblems' | 'freshFindings' | 'freshProblems', number> => ({
  fixedFindings: c.before.filter((o) => o.result === 'fixed').length,
  fixedProblems: c.fixed.length,
  freshFindings: c.after.filter((o) => o.result === 'fresh').length,
  freshProblems: c.fresh.length,
});

const keysOf = (problems: ReadonlyArray<{ groupKey: string }>): string[] => problems.map((p) => p.groupKey).sort();

const arbitraryTaking = fc.record({ kind: fc.constantFrom('page', 'width', 'check', 'flow'), index: fc.nat(5) });

/** `spec` without one page, one width, one check or one flow */
function without(spec: Spec, take: { kind: string; index: number }): Spec {
  const next: Spec = { pages: [...spec.pages], checks: [...spec.checks], present: spec.present, flows: [...spec.flows] };
  if (take.kind === 'page') next.pages[take.index % next.pages.length] = false;
  if (take.kind === 'width') ROUTES.forEach((route) => (next.pages[pageIndex(route, WIDTHS[take.index % WIDTHS.length] as number)] = false));
  if (take.kind === 'check') next.checks = next.checks.filter((c) => c !== CHECKS[take.index % CHECKS.length]);
  if (take.kind === 'flow') next.flows[take.index % next.flows.length] = false;
  return next;
}

describe('the comparison of two runs, over any run', () => {
  it.prop([arbitrarySpec, arbitrarySpec])('every unsuppressed finding of the earlier run has exactly one result, and none of them is also new', (a, b) => {
    const then = build(a);
    const now = build(b);
    const { before, after } = compareRuns(then, now);
    expect(before.map((o) => o.finding.id).sort()).toEqual(then.findings.map((f) => f.id).sort());
    const partner = new Set(before.flatMap((o) => (o.with === undefined ? [] : [o.with.id])));
    expect(after.filter((o) => partner.has(o.finding.id))).toEqual([]);
    expect(after.length + partner.size).toBe(now.findings.length);
  });

  it.prop([arbitrarySpec])('a run compared with itself has no change and nothing it did not look at', (spec) => {
    const same = build(spec);
    const c = compareRuns(same, same);
    expect([c.fresh, c.fixed, c.nowGating]).toEqual([[], [], []]);
    expect([c.nowIgnored, c.unseen, c.notCompared, c.notChecked]).toEqual([0, 0, 0, 0]);
    expect(c.still).toBe(new Set(same.findings.map((f) => f.groupKey)).size);
  });

  it.prop([arbitrarySpec, arbitrarySpec, arbitraryTaking], { numRuns: MANY })('taking any page, width, check or flow away from this run never raises fixed', (a, b, take) => {
    const then = build(a);
    const before = totals(compareRuns(then, build(b)));
    const after = totals(compareRuns(then, build(without(b, take))));
    expect(after.fixedFindings).toBeLessThanOrEqual(before.fixedFindings);
    expect(after.fixedProblems).toBeLessThanOrEqual(before.fixedProblems);
  });

  it.prop([arbitrarySpec, arbitrarySpec, arbitraryTaking], { numRuns: MANY })('taking any page, width, check or flow away from the earlier run never raises new', (a, b, take) => {
    const now = build(b);
    const before = totals(compareRuns(build(a), now));
    const after = totals(compareRuns(build(without(a, take)), now));
    expect(after.freshFindings).toBeLessThanOrEqual(before.freshFindings);
    expect(after.freshProblems).toBeLessThanOrEqual(before.freshProblems);
  });

  it.prop([arbitrarySpec, arbitrarySpec])('when both runs looked at everything, what is fixed from a to b is what is new from b to a', (a, b) => {
    const [first, second] = [build(full(a)), build(full(b))];
    const forward = compareRuns(first, second);
    const backward = compareRuns(second, first);
    expect(keysOf(forward.fixed)).toEqual(keysOf(backward.fresh));
    expect(keysOf(forward.fresh)).toEqual(keysOf(backward.fixed));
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
