// `ComparedRun.coverage` as a whole (D419): the problems that no longer fail the run, what makes two runs comparable, the history,
// the two properties (a run against itself, and the two runs swapped), hostile reports, and two reports made the way a run makes them.
import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { buildReport, type AskedSpec, type FlowResult, type ReportMeta, type RunAsked, type RunOutcome } from '@smokejumper/core';
import { buildCompareExtras } from '../src/compare/extras';
import { historyOf } from '../src/compare/history';
import { recordOf } from '../src/compare/record';
import { NOW, THEN, type BuiltPage } from './compare-built';
import { ALL_CHECKS } from './compare-fixture';
import { at, between, coverage, lines, reportOf, setting, spec, type Told } from './compare-coverage-run';

const overflow = (gating: boolean, checkId = 'overflow'): BuiltPage => ({ route: '/a', w: 375, specId: 'home', raws: [{ checkId, target: 'h1', gating }] as BuiltPage['raws'] });
const home = (over: Partial<AskedSpec> = {}) => spec('home', '/a', over);

describe('a problem that is still there and no longer fails the run', () => {
  const softened = (then: Told, now: Told, checkId = 'overflow') => between([[overflow(true, checkId)], then], [[overflow(false, checkId)], now]).softened;

  it('is listed, and the cause is unknown when the reports do not tell', () => {
    const got = softened({}, {});
    expect(got.total).toBe(1);
    expect(got.rows.map((r) => [r.source, r.route, r.because])).toEqual([['overflow', '/a', 'unknown']]);
  });

  it('because its spec went back to draft', () => {
    expect(softened({ asked: [home()] }, { asked: [home({ status: 'draft' })] }).rows.map((r) => r.because)).toEqual(['draft']);
  });

  it('because a setting that decides it differs', () => {
    const gate = (on: boolean): Told => ({ settings: [setting('checks.a11y.gate', on)] });
    expect(softened(gate(true), gate(false), 'a11y').rows.map((r) => r.because)).toEqual(['setting']);
  });

  it('because it was accepted in the baseline', () => {
    const now = reportOf(NOW, [overflow(false)]);
    now.findings = now.findings.map((f) => ({ ...f, status: 'baseline' as const }));
    expect(coverage(reportOf(THEN, [overflow(true)]), now).softened.rows.map((r) => r.because)).toEqual(['baseline']);
  });

  it('is not one that fails the run still, nor one that never did (near miss)', () => {
    expect(between([[overflow(true)]], [[overflow(true)]]).softened.total).toBe(0);
    expect(between([[overflow(false)]], [[overflow(false)]]).softened.total).toBe(0);
  });

  const ignoredNow = (gating: boolean) => {
    const now = reportOf(NOW, [overflow(gating)]);
    now.findings = now.findings.map((f) => ({ ...f, status: 'suppressed' as const, gating: false }));
    return coverage(reportOf(THEN, [overflow(gating)]), now);
  };

  it('a problem that failed and is ignored now is named with that reason, once', () => {
    const got = ignoredNow(true);

    expect(got.softened.rows.map((r) => [r.source, r.route, r.because])).toEqual([['overflow', '/a', 'ignored']]);
    expect(got.softened.by).toEqual({ ignored: 1 });
    expect(got.ignoredNow.total).toBe(0);
  });

  it('a problem that never failed and is ignored now is listed by name (near miss)', () => {
    const got = ignoredNow(false);

    expect(got.ignoredNow.rows.map((r) => [r.source, r.route])).toEqual([['overflow', '/a']]);
    expect(got.softened.total).toBe(0);
  });
});

describe('what the two runs are', () => {
  it('are comparable when of one command and address and both finished', () => {
    expect(between([at('/a')], [at('/a')]).comparable).toBe(true);
    expect(between([at('/a')], [at('/a'), { exitCode: 2 }]).comparable).toBe(false);
    expect(between([at('/a')], [at('/a'), { run: { command: 'crawl' } }]).comparable).toBe(false);
    expect(between([at('/a')], [at('/a'), { run: { baseURL: 'http://other.test' } }]).comparable).toBe(false);
  });

  it('says which recorded their specs, and nothing of specs when one did not', () => {
    const got = between([at('/a')], [at('/a'), { asked: [home()] }]);
    expect(got.specsRecorded).toEqual({ then: false, now: true });
    expect(got).toMatchObject({ changes: [], specs: [], specsTotal: 0 });
  });

  it('counts every change in the totals and lists at most sixty, the less ones first', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => spec(`s${String(i).padStart(2, '0')}`, '/a', { invariants: ['x'] }));
    const got = between([at('/a'), { asked: many(80) }], [at('/a'), { asked: many(80).map((s) => ({ ...s, invariants: [] })), settings: [] }]);
    expect(got.changes).toHaveLength(60);
    expect(got.totals).toEqual({ less: 80, softer: 0, narrowed: 0, more: 0, stricter: 0, neutral: 0 });
  });

  it('orders by effect, then the biggest first', () => {
    const then = [home({ invariants: ['a'], flows: [{ id: 'f', steps: ['1', '2', '3'] }], budgets: { lcpMs: 1 } })];
    const now = [home({ invariants: [], flows: [{ id: 'f', steps: ['1'] }] })];
    expect(between([at('/a'), { asked: then }], [at('/a', '/b'), { asked: now }]).changes.map((c) => `${c.effect} ${c.kind} ${c.count}`)).toEqual([
      'less step 2', 'less invariant 1', 'softer budget 1', 'more route 1',
    ]);
  });
});

describe('a report of 0.3 on either side', () => {
  /** A report of 0.3 has no `looked`, `config`, `asked`, `screens` or `excluded`. */
  const old = (id: string) => {
    const report = reportOf(id, at('/a', '/b'));
    const { looked, config, asked, screens, excluded, ...run } = report.run;
    return { ...report, run };
  };
  const recorded = (id: string) => reportOf(id, at('/a', '/b'), { asked: [home({ budgets: { lcpMs: 1 } })], settings: [setting('exclude', ['/x'], { items: ['/x'] }), setting('perf.gateBudgets', false)], rulesOff: ['unused-js'] });

  it.each([
    ['the earlier one', old(THEN), recorded(NOW), { then: false, now: true }],
    ['the later one', recorded(THEN), old(NOW), { then: true, now: false }],
  ])('%s: nothing is called changed that it did not record', (_name, then, now, specsRecorded) => {
    const got = coverage(then, now);
    expect(got.changes).toEqual([]);
    expect(got).toMatchObject({ specs: [], specsTotal: 0, specsRecorded });
  });
});

describe('the history', () => {
  it('counts the routes, flows and steps of each run, and says null where the specs were not recorded', () => {
    const asked = [home({ flows: [{ id: 'f', steps: ['1', '2'] }] }), spec('other', '/b', { run: 'not-chosen', flows: [{ id: 'g', steps: ['1'] }] })];
    const now = recordOf(reportOf(NOW, at('/a', '/b'), { asked }));
    const earlier = recordOf(reportOf(THEN, at('/a')));
    expect(historyOf(now, [earlier]).points.map((p) => p.checked)).toEqual([{ routes: 1, sizes: 1, flows: null, steps: null }, { routes: 2, sizes: 1, flows: 1, steps: 2 }]);
  });

  it('counts the screen sizes a run loaded its pages at, not those it skipped', () => {
    const pages: BuiltPage[] = [{ route: '/a', w: 375 }, { route: '/a', w: 1440 }, { route: '/b', w: 375 }, { route: '/b', w: 768, skipped: true }];

    expect(historyOf(recordOf(reportOf(NOW, pages)), []).points[0]?.checked).toMatchObject({ routes: 2, sizes: 2 });
  });

  it('counts no flows of a crawl, and none of a list that is not whole', () => {
    const asked = [home({ flows: [{ id: 'f', steps: ['1'] }] })];
    const checked = (told: Told) => historyOf(recordOf(reportOf(NOW, at('/a'), told)), []).points[0]?.checked;
    expect(checked({ asked, run: { mode: 'crawl' } })).toEqual({ routes: 1, sizes: 1, flows: 0, steps: 0 });
    expect(checked({ asked, moreSpecs: 1 })).toEqual({ routes: 1, sizes: 1, flows: null, steps: null });
    expect(checked({ asked: [home({ cut: true })] })).toEqual({ routes: 1, sizes: 1, flows: null, steps: null });
  });
});

describe('the comparison the page is drawn from', () => {
  it('holds the coverage of each earlier run', async () => {
    const then = recordOf(reportOf(THEN, at('/a', '/b')));
    const scan = { runs: [{ rec: then, dir: '/nowhere' }], how: 'group' as const, warnings: [], cut: false };
    const got = await buildCompareExtras({ report: reportOf(NOW, at('/a')), place: { runsDir: '/nowhere', id: NOW, name: null }, stats: null, scan, chosen: null });
    expect(got.runs[0]?.coverage?.totals.less).toBe(1);
    expect(got.history.at(-1)?.checked).toEqual({ routes: 1, sizes: 1, flows: null, steps: null });
  });
});

const ROUTES = ['/a', '/b', '/c'];
const some = <T>(values: readonly T[]) => fc.subarray([...values]);
const arbitrarySpec = (id: string) =>
  fc.record({
    run: fc.constantFrom('yes' as const, 'not-chosen' as const, 'excluded' as const),
    status: fc.constantFrom('draft' as const, 'approved' as const),
    flows: some(['f', 'g']),
    steps: some(['one', 'two', 'three']),
    invariants: some(['i', 'j']),
    ignores: some(['p', 'q']),
    lcp: fc.option(fc.constantFrom(1000, 2000), { nil: undefined }),
  }).map((v): AskedSpec => spec(id, `/${id}`, {
    run: v.run, status: v.status, invariants: v.invariants,
    flows: v.flows.map((f) => ({ id: f, steps: v.steps, expect: 'done' })),
    ignores: v.ignores.map((pattern) => ({ check: 'console', pattern })),
    ...(v.lcp === undefined ? {} : { budgets: { lcpMs: v.lcp } }),
  }));

const arbitraryRun = fc.record({
  routes: fc.subarray(ROUTES, { minLength: 1 }),
  wide: fc.boolean(),
  asked: fc.tuple(fc.option(arbitrarySpec('a'), { nil: null }), fc.option(arbitrarySpec('b'), { nil: null }), fc.option(arbitrarySpec('c'), { nil: null })),
  exclude: some(['/x', '/y']),
  slow: fc.constantFrom(3000, 9000),
  gate: fc.boolean(),
  dev: fc.boolean(),
  checks: some(ALL_CHECKS.slice(0, 3)),
}).map((v): [BuiltPage[], Told] => [
  v.routes.flatMap((route) => (v.wide ? [{ route, w: 375 }, { route, w: 1440 }] : [{ route, w: 375 }])),
  {
    asked: v.asked.filter((s): s is AskedSpec => s !== null),
    settings: [setting('exclude', v.exclude, { items: v.exclude }), setting('perf.slowFailMs', v.slow), setting('perf.gateBudgets', v.gate)],
    checks: v.checks,
    run: { devServer: v.dev },
  },
]);

/** How many things of each effect, over the changes. */
const sum = (changes: ReadonlyArray<{ effect: string; count: number }>, ...effects: string[]): number =>
  changes.filter((c) => effects.includes(c.effect)).reduce((total, c) => total + c.count, 0);

describe('properties of the coverage', () => {
  test.prop([arbitraryRun], { numRuns: 100 })('a run against itself has no change', (run) => {
    const got = between(run, run);
    expect(got.changes).toEqual([]);
    expect(got.specs).toEqual([]);
  });

  test.prop([arbitraryRun, arbitraryRun], { numRuns: 200 })('swapping the runs swaps less with more and softer with stricter', (a, b) => {
    const [there, back] = [between(a, b).changes, between(b, a).changes];
    expect(sum(there, 'less', 'narrowed')).toBe(sum(back, 'more'));
    expect(sum(there, 'more')).toBe(sum(back, 'less', 'narrowed'));
    expect(sum(there, 'softer')).toBe(sum(back, 'stricter'));
    expect(sum(there, 'stricter')).toBe(sum(back, 'softer'));
  });
});

describe('a hostile report', () => {
  it('cannot make the lists long or the texts large, and its markup stays text', () => {
    const long = `<img src=x onerror=alert(1)>${'y'.repeat(100_000)}`;
    const asked = Array.from({ length: 300 }, (_, i) => spec(`s${i}`, '/a', { invariants: [`${long}${i}`], flows: [{ id: long, steps: [long] }] }));
    const got = between([at('/a'), { asked }], [at('/a'), { asked: [] }]);
    expect(got.changes.length).toBeLessThanOrEqual(60);
    expect(JSON.stringify(got).length).toBeLessThan(200_000);
    expect(got.specs.length).toBeLessThanOrEqual(30);
    for (const change of got.changes) for (const name of change.names) expect(name.length).toBeLessThan(450);
  });
});

const PAY = ['open the cart', 'click Pay', 'wait for the receipt'];
const flow = (steps: readonly string[]): FlowResult => ({
  specId: 'cart', route: '/cart', flowId: 'pay', viewport: 375, status: 'passed', attempts: 1, modelCalls: 0, durationMs: 1,
  steps: steps.map((text, index) => ({ index, text, status: 'passed', durationMs: 1 })) as FlowResult['steps'],
});

/** A report as a run makes it: `buildReport` writes `run.asked` and `run.config`. */
function made(id: string, routes: readonly string[], steps: readonly string[], told: Partial<ReportMeta>, asked: RunAsked) {
  const outcome: RunOutcome = {
    pages: routes.map((route) => ({ route, url: `http://localhost:3000${route}`, viewport: 375, kind: 'page', status: 200, durationMs: 1, metrics: {} })),
    findings: [], flows: [flow(steps)], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T09:00:00.000Z', durationMs: 1,
    budgetExhausted: false, looked: { checks: [...ALL_CHECKS], rulesOff: [] },
  };
  const meta: ReportMeta = { toolVersion: '0.4.0', runId: id, mode: 'run', baseURL: 'http://localhost:3000', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0, asked, ...told };
  return buildReport(outcome, meta, { baseline: null, specs: [] });
}

describe('a run that passes because it checked less', () => {
  it('names the route left out, the step dropped and the budget removed', () => {
    const cart = (steps: readonly string[], budgets?: { lcpMs: number }) =>
      spec('cart', '/cart', { flows: [{ id: 'pay', steps: [...steps] }], ...(budgets ? { budgets } : {}), digest: `${steps.length}`.repeat(64) });
    const then = made(THEN, ['/admin', '/cart'], PAY, {}, { specs: [spec('admin', '/admin'), cart(PAY, { lcpMs: 2000 })], more: 0 });
    const now = made(NOW, ['/cart'], PAY.slice(0, 2), { excluded: { patterns: ['/admin'], paths: ['/admin'] } }, { specs: [spec('admin', '/admin', { run: 'excluded' }), cart(PAY.slice(0, 2))], more: 0 });

    const got = coverage(then, now);

    expect(then.summary.exitCode).toBe(0);
    expect(now.summary.exitCode).toBe(0);
    expect(got.comparable).toBe(true);
    expect(lines(got)).toEqual(['less route 1 /admin exclude', 'less step cart pay 1 wait for the receipt', 'softer budget cart 1 lcpMs']);
    expect(got.totals).toEqual({ less: 2, softer: 1, narrowed: 0, more: 0, stricter: 0, neutral: 0 });
  });
});
