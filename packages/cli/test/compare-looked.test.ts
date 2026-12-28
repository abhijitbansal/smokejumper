import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONFIG_REFERENCE } from '@smokejumper/spec';
import type { Report } from '@smokejumper/core';
import { PERF_LIMITS } from '../src/compare/looked';
import { recordOf, type RunRec } from '../src/compare/record';
import { classify, compareRuns } from '../src/compare/rule';
import { pageOf } from './analyze-fixture';
import { finding, flow, page, run } from './compare-fixture';
import { overflow, reportOn } from './compare-world';

/** The result of the earlier finding `f1`, and why it was not looked for when it was not. */
function thenResult(then: RunRec, now: RunRec): { result: string; why?: string } {
  const outcome = classify(then, now).before.find((o) => o.finding.id === 'f1');
  if (outcome === undefined) throw new Error('no earlier finding f1');
  return outcome.why === undefined ? { result: outcome.result } : { result: outcome.result, why: outcome.why };
}

const F = (over: Parameters<typeof finding>[0] = {}) => finding({ id: 'f1', ...over });
const same = { routes: ['/a'], widths: [375] };
const at = (route: string, flowId: string, over: Parameters<typeof flow>[2] = {}) => flow(route, 375, { flowId, ...over });
const stopped = (reached: number) => ({ finished: false, reached });
const FLOW_NOT_CHECKED = { result: 'not-checked', why: 'flow' };

describe('finding H3: a problem that can have been seen inside a flow is fixed only when every flow the earlier run started got as far', () => {
  it.each<[string, () => [RunRec, RunRec], { result: string; why?: string }]>([
    [
      'the earlier flow failed at step 3 and saw the problem; this flow failed at step 1: not checked',
      () => [run({ ...same, findings: [F()], flows: [at('/a', 'pay', stopped(2))] }), run({ ...same, flows: [at('/a', 'pay', stopped(0))] })],
      FLOW_NOT_CHECKED,
    ],
    [
      'the earlier flow failed at step 3; this one failed at step 3 too and the problem is gone: fixed',
      () => [run({ ...same, findings: [F()], flows: [at('/a', 'pay', stopped(2))] }), run({ ...same, flows: [at('/a', 'pay', stopped(2))] })],
      { result: 'fixed' },
    ],
    [
      'the earlier flow failed at step 3; this one failed at step 4: it got farther, so fixed',
      () => [run({ ...same, findings: [F()], flows: [at('/a', 'pay', stopped(2))] }), run({ ...same, flows: [at('/a', 'pay', stopped(3))] })],
      { result: 'fixed' },
    ],
    [
      'the earlier flow failed at step 3; this one passed: fixed',
      () => [run({ ...same, findings: [F()], flows: [at('/a', 'pay', stopped(2))] }), run({ ...same, flows: [at('/a', 'pay')] })],
      { result: 'fixed' },
    ],
    [
      'the earlier flow passed; this one failed at its last step: not checked, it did not run to its end',
      () => [run({ ...same, findings: [F()], flows: [at('/a', 'pay')] }), run({ ...same, flows: [at('/a', 'pay', stopped(2))] })],
      FLOW_NOT_CHECKED,
    ],
    [
      'two flows on one route: the one that saw the problem was skipped now, the other finished: not checked',
      () => [
        run({ ...same, findings: [F()], flows: [at('/a', 'search'), at('/a', 'pay', stopped(2))] }),
        run({ ...same, flows: [at('/a', 'search'), at('/a', 'pay', { finished: false })] }),
      ],
      FLOW_NOT_CHECKED,
    ],
    [
      'two flows on one route, both got as far now: fixed (control)',
      () => [
        run({ ...same, findings: [F()], flows: [at('/a', 'search'), at('/a', 'pay', stopped(2))] }),
        run({ ...same, flows: [at('/a', 'search'), at('/a', 'pay', stopped(2))] }),
      ],
      { result: 'fixed' },
    ],
    [
      'the earlier flow ended in error after producing the finding, and this run has no flow: not checked',
      () => [run({ ...same, findings: [F()], flows: [at('/a', 'pay', stopped(0))] }), run({ ...same })],
      FLOW_NOT_CHECKED,
    ],
    [
      'a flow of another route does not matter (control)',
      () => [run({ routes: ['/a', '/b'], widths: [375], findings: [F()], flows: [at('/b', 'pay')] }), run({ routes: ['/a', '/b'], widths: [375] })],
      { result: 'fixed' },
    ],
    [
      'a flow the earlier run skipped did not start, so it is not asked for (control)',
      () => [run({ ...same, findings: [F()], flows: [at('/a', 'pay', { finished: false })] }), run({ ...same })],
      { result: 'fixed' },
    ],
    [
      'the flows pass of this run did not finish the check of the finding: not checked',
      () => [
        run({ ...same, findings: [F()], flows: [at('/a', 'pay')], pages: [page('/a', 375), page('/a', 375, { kind: 'flows' })] }),
        run({ ...same, flows: [at('/a', 'pay')], pages: [page('/a', 375), page('/a', 375, { kind: 'flows', unfinished: ['console'] })] }),
      ],
      FLOW_NOT_CHECKED,
    ],
    [
      'the flows pass of this run did not finish another check: fixed (control)',
      () => [
        run({ ...same, findings: [F()], flows: [at('/a', 'pay')], pages: [page('/a', 375), page('/a', 375, { kind: 'flows' })] }),
        run({ ...same, flows: [at('/a', 'pay')], pages: [page('/a', 375), page('/a', 375, { kind: 'flows', unfinished: ['a11y'] })] }),
      ],
      { result: 'fixed' },
    ],
  ])('%s', (_name, build, expected) => {
    const [then, now] = build();
    expect(thenResult(then, now)).toEqual(expected);
  });

  /** the same finding 1 through the reports a run writes: a flow that failed at step 3, then at step 1 */
  const flowOf = (status: Report['flows'][number]['status'], steps: Array<Report['flows'][number]['steps'][number]['status']>): Report['flows'][number] => ({
    specId: 's',
    route: '/a',
    flowId: 'pay',
    viewport: 375,
    status,
    attempts: 1,
    steps: steps.map((s, index) => ({ index, text: `step ${index}`, status: s })),
    modelCalls: 0,
    durationMs: 1,
  });

  it('through the report: an error seen at step 3 is not fixed by a run whose flow failed at step 1', () => {
    const earlier = reportOn({ day: 1, findings: [overflow(1, { source: 'console' })], over: { flows: [flowOf('failed', ['passed', 'passed', 'failed'])] } });
    const later = reportOn({ day: 2, over: { flows: [flowOf('failed', ['failed'])] } });
    const comparison = compareRuns(recordOf(earlier), recordOf(later));
    expect([comparison.fixed.length, comparison.notChecked]).toEqual([0, 1]);
  });

  it('through the report: a flow that got as far again lets the fix be said (control)', () => {
    const earlier = reportOn({ day: 1, findings: [overflow(1, { source: 'console' })], over: { flows: [flowOf('failed', ['passed', 'passed', 'failed'])] } });
    const later = reportOn({ day: 2, pages: [pageOf('/a', 375)], over: { flows: [flowOf('failed', ['passed', 'passed', 'failed'])] } });
    expect(compareRuns(recordOf(earlier), recordOf(later)).fixed).toHaveLength(1);
  });
});

describe('a report that recorded nothing of what it looked at (before 0.4)', () => {
  it('is not assumed to have run a check that came later, so a finding of one is never new against it (D581)', () => {
    const report = reportOn({ day: 1 });
    delete report.run.looked;
    const { checks } = recordOf(report).looked;
    expect([checks.has('overflow'), checks.has('content'), checks.has('page-basics')]).toEqual([true, false, false]);
  });
});

describe('finding M5: a limit that differs between the runs hides a perf finding that is gone, so it is not fixed', () => {
  const perf = (rule: string, over: Parameters<typeof finding>[0] = {}) => F({ source: 'perf', rule, ...over });
  const settings = (entries: Array<[string, string]>) => ({ settings: new Map(entries) });
  /** a run whose spec of `/a` sets an LCP budget */
  const budgeted: Partial<RunRec> = { asked: { more: 0, specs: [{ id: 'home', route: '/a', run: 'yes', status: 'approved', flows: [], invariants: [], ignores: [], budgets: { lcpMs: 1000 }, digest: 'd' }] } };

  it.each<[string, () => [RunRec, RunRec], string]>([
    ['large-js with a raised perf.largeJsKb', () => [run({ ...same, findings: [perf('large-js')], ...settings([['perf.largeJsKb', '300']]) }), run({ ...same, ...settings([['perf.largeJsKb', '900']]) })], 'not-compared'],
    ['slow-load with a raised perf.slowWarnMs', () => [run({ ...same, findings: [perf('slow-load', { measured: '' })], ...settings([['perf.slowWarnMs', '5000']]) }), run({ ...same, ...settings([['perf.slowWarnMs', '9000']]) })], 'not-compared'],
    ['slow-request with a longer list in perf.longRequests', () => [run({ ...same, findings: [perf('slow-request', { measured: 'GET /x' })], ...settings([['perf.longRequests', '[]']]) }), run({ ...same, ...settings([['perf.longRequests', '["/x"]']]) })], 'not-compared'],
    ['slow-api, which also reads the limits of slow-request', () => [run({ ...same, findings: [perf('slow-api', { measured: 'GET /x' })], ...settings([['perf.slowWarnMs', '5000']]) }), run({ ...same, ...settings([['perf.slowWarnMs', '500']]) })], 'not-compared'],
    ['slow-request with a raised perf.slowApiMs: the lowest band of the request moves with it (F9a)', () => [run({ ...same, findings: [perf('slow-request', { measured: 'GET /x' })], ...settings([['perf.slowApiMs', '1000']]) }), run({ ...same, ...settings([['perf.slowApiMs', '9000']]) })], 'not-compared'],
    ['a request that failed, with another list of apiOrigins: the origin of an API decides which requests are looked at (F9b)', () => [run({ ...same, findings: [F({ source: 'failed-requests' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'not-compared'],
    ['a duplicate request, with another list of apiOrigins (F9b)', () => [run({ ...same, findings: [F({ source: 'duplicate-requests' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'not-compared'],
    ['uncompressed-text, with another list of apiOrigins (F9b)', () => [run({ ...same, findings: [perf('uncompressed-text')], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'not-compared'],
    ['no-cache-static, with another list of apiOrigins (F9b)', () => [run({ ...same, findings: [perf('no-cache-static')], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'not-compared'],
    ['slow-api, with another list of apiOrigins (F9b)', () => [run({ ...same, findings: [perf('slow-api', { measured: 'GET /x' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'not-compared'],
    ['slow-request, with another list of apiOrigins (F9b)', () => [run({ ...same, findings: [perf('slow-request', { measured: 'GET /x' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'not-compared'],
    ['large-js does not read apiOrigins: fixed (control)', () => [run({ ...same, findings: [perf('large-js')], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['a console finding: an exception from a listed origin gates and one from another does not, so the list decides (R1)', () => [run({ ...same, findings: [F({ source: 'console' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'not-compared'],
    ['secret-in-url: a credential sent to a listed origin is not reported, so a longer list makes it go (R1)', () => [run({ ...same, findings: [perf('secret-in-url', { source: 'security' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'not-compared'],
    ['open-cors: the headers of a listed origin are read, so an emptied list makes it go (R1)', () => [run({ ...same, findings: [perf('open-cors', { source: 'security' })], ...settings([['apiOrigins', '["https://api.test"]']]) }), run({ ...same, ...settings([['apiOrigins', '[]']]) })], 'not-compared'],
    ['cookie-flags: the cookies of a listed origin are read (R1)', () => [run({ ...same, findings: [perf('cookie-flags', { source: 'security' })], ...settings([['apiOrigins', '["https://api.test"]']]) }), run({ ...same, ...settings([['apiOrigins', '[]']]) })], 'not-compared'],
    ['server-disclosure: the headers of a listed origin are read (R1)', () => [run({ ...same, findings: [perf('server-disclosure', { source: 'security' })], ...settings([['apiOrigins', '["https://api.test"]']]) }), run({ ...same, ...settings([['apiOrigins', '[]']]) })], 'not-compared'],
    ['missing-headers reads the document of the page only: fixed (control)', () => [run({ ...same, findings: [perf('missing-headers', { source: 'security' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['mixed-content does not read apiOrigins: fixed (control)', () => [run({ ...same, findings: [perf('mixed-content', { source: 'security' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['the empty lists of a listed origin are read (D538)', () => [run({ ...same, checks: ['layout'], findings: [F({ source: 'layout', rule: 'empty', otherOrigin: false })], ...settings([['apiOrigins', '["https://api.test"]']]) }), run({ ...same, checks: ['layout'], ...settings([['apiOrigins', '[]']]) })], 'not-compared'],
    ['another rule of layout does not read apiOrigins: fixed (control)', () => [run({ ...same, checks: ['layout'], findings: [F({ source: 'layout', rule: 'covered' })], ...settings([['apiOrigins', '["https://api.test"]']]) }), run({ ...same, checks: ['layout'], ...settings([['apiOrigins', '[]']]) })], 'fixed'],
    ['an overflow finding does not read apiOrigins: fixed (control)', () => [run({ ...same, findings: [F({ source: 'overflow' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['a request of the own origin that failed, with another list of apiOrigins: it is judged as ever, so fixed (R2)', () => [run({ ...same, findings: [F({ source: 'failed-requests', otherOrigin: false })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://cdn.test"]']]) })], 'fixed'],
    ['a slow request of the own origin, with another list of apiOrigins: fixed (R2)', () => [run({ ...same, findings: [perf('slow-request', { measured: 'GET /x', otherOrigin: false })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://cdn.test"]']]) })], 'fixed'],
    ['the same apiOrigins in both runs: fixed (control)', () => [run({ ...same, findings: [F({ source: 'failed-requests' })], ...settings([['apiOrigins', '["https://api.test"]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['apiOrigins that only one run recorded does not count: fixed (control)', () => [run({ ...same, findings: [F({ source: 'failed-requests' })], ...settings([]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['a budget rule when neither run recorded its specs: whether the budget is still there is not known', () => [run({ ...same, findings: [perf('budget-lcp')] }), run({ ...same })], 'not-compared'],
    // a crawl applies the budgets of a spec to the page the spec covers, so what the two runs recorded decides, not their kind
    ['a budget rule when one run is a crawl and both have the budget: fixed (control)', () => [run({ ...same, ...budgeted, findings: [perf('budget-lcp')] }), run({ ...same, ...budgeted, crawl: true })], 'fixed'],
    ['a budget rule when both runs have the budget: fixed (control)', () => [run({ ...same, ...budgeted, findings: [perf('budget-lcp')] }), run({ ...same, ...budgeted })], 'fixed'],
    ['the same limits in both runs: fixed (control)', () => [run({ ...same, findings: [perf('large-js')], ...settings([['perf.largeJsKb', '300']]) }), run({ ...same, ...settings([['perf.largeJsKb', '300']]) })], 'fixed'],
    ['a limit of another rule that differs: fixed (control)', () => [run({ ...same, findings: [perf('large-js')], ...settings([['perf.heavyPageKb', '3072']]) }), run({ ...same, ...settings([['perf.heavyPageKb', '1']]) })], 'fixed'],
    ['a limit that only one run recorded does not count: fixed (control)', () => [run({ ...same, findings: [perf('large-js')], ...settings([]) }), run({ ...same, ...settings([['perf.largeJsKb', '900']]) })], 'fixed'],
    ['a run that stored no settings does not count: fixed (control)', () => [run({ ...same, findings: [perf('large-js')] }), run({ ...same, ...settings([['perf.largeJsKb', '900']]) })], 'fixed'],
    ['perf.gateBudgets changes whether a finding fails the run, not whether it is there: fixed (control)', () => [run({ ...same, ...budgeted, findings: [perf('budget-lcp')], ...settings([['perf.gateBudgets', 'false']]) }), run({ ...same, ...budgeted, ...settings([['perf.gateBudgets', 'true']]) })], 'fixed'],
    ['a finding of another check is not read for perf limits: fixed (control)', () => [run({ ...same, findings: [F({ source: 'console' })], ...settings([['perf.largeJsKb', '300']]) }), run({ ...same, ...settings([['perf.largeJsKb', '900']]) })], 'fixed'],
  ])('%s', (_name, build, result) => {
    const [then, now] = build();
    expect(thenResult(then, now).result).toBe(result);
  });

  it('a new perf finding is not new either when a limit that can show it differs (the same rule, the other way round)', () => {
    const then = run({ ...same, ...settings([['perf.largeJsKb', '900']]) });
    const now = run({ ...same, findings: [perf('large-js')], ...settings([['perf.largeJsKb', '300']]) });
    expect(compareRuns(then, now)).toMatchObject({ fresh: [], notCompared: 1 });
  });

  it('R2: a new failure on the own origin is new when an unrelated origin is added to apiOrigins', () => {
    const then = run({ ...same, ...settings([['apiOrigins', '[]']]) });
    const now = run({ ...same, findings: [F({ source: 'failed-requests', otherOrigin: false, gating: true })], ...settings([['apiOrigins', '["https://cdn.test"]']]) });
    expect(compareRuns(then, now)).toMatchObject({ notCompared: 0 });
    expect(compareRuns(then, now).fresh.map((p) => p.findings.map((f) => f.id))).toEqual([['f1']]);
  });

  it('R2: a new failure on another origin is not new when the list of apiOrigins differs (control)', () => {
    const then = run({ ...same, ...settings([['apiOrigins', '[]']]) });
    const now = run({ ...same, findings: [F({ source: 'failed-requests', otherOrigin: true, gating: true })], ...settings([['apiOrigins', '["https://cdn.test"]']]) });
    expect(compareRuns(then, now)).toMatchObject({ fresh: [], notCompared: 1 });
  });

  it('R2, through the digest of reports: an uncaught exception of the app that is new is new, though an unrelated origin was added to apiOrigins', () => {
    const exception = overflow(1, { source: 'console', gating: true, details: { count: 1, phase: 'load' } });
    const withList = (list: string): RunRec => ({ ...recordOf(reportOn({ day: list === '[]' ? 1 : 2, findings: list === '[]' ? [] : [exception] })), settings: new Map([['apiOrigins', list]]) });
    const comparison = compareRuns(withList('[]'), withList('["https://cdn.test"]'));
    expect({ fresh: comparison.fresh.length, notCompared: comparison.notCompared }).toEqual({ fresh: 1, notCompared: 0 });
  });

  it('R1: a script of another origin is judged by the list, so unused-js that a shorter list left out is not fixed', () => {
    const then = run({ ...same, findings: [perf('unused-js')], ...settings([['apiOrigins', '["https://cdn.test"]']]) });
    const now = run({ ...same, ...settings([['apiOrigins', '[]']]) });
    expect(compareRuns(then, now)).toMatchObject({ fixed: [], notCompared: 1 });
  });

  it.each<[string, string, { fixed: number; notCompared: number }]>([
    ['another origin, which the list decides', 'https://cdn.host.test/app.js', { fixed: 0, notCompared: 1 }],
    ['the run\'s own origin, which it does not', 'http://localhost:3000/app.js', { fixed: 1, notCompared: 0 }],
  ])('R1, through the digest of reports: a console.error written at %s', (_name, location, expected) => {
    const found = overflow(1, { source: 'console', gating: true, details: { count: 1, phase: 'load', location } });
    const withList = (day: 1 | 2, list: string, findings: Array<typeof found>): RunRec => ({ ...recordOf(reportOn({ day, findings })), settings: new Map([['apiOrigins', list]]) });
    const comparison = compareRuns(withList(1, '["https://cdn.host.test"]', [found]), withList(2, '[]', []));
    expect({ fixed: comparison.fixed.length, notCompared: comparison.notCompared }).toEqual(expected);
  });

  /** The files of the checks and of the core that read `apiOrigins`: each is in the table of `decidingSettings`, for the rules that it reads it for. */
  it('R1: the readers of apiOrigins are the ones the table was made for, so that a new reader is looked at', () => {
    const readers = ['checks', 'core'].flatMap((pkg) => {
      const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', pkg, 'src');
      return readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.ts') && /\bapiOrigins\b/.test(readFileSync(join(dir, name), 'utf8')))
        .map((name) => `${pkg}/${name}`);
    });
    expect(readers.sort()).toEqual([
      // the readers that decide which findings there are, and the rules or checks of the table they stand for
      'checks/console.ts', // console
      'checks/duplicate-requests.ts', // duplicate-requests
      'checks/failed-requests.ts', // failed-requests
      'checks/layout.ts', // empty
      'checks/perf-audits.ts', // uncompressed-text, no-cache-static, slow-api, slow-request
      'checks/perf.ts', // hands the setting to perf-audits
      'checks/security-content.ts', // secret-in-url
      'checks/security.ts', // secret-in-url, and the headers of a listed origin: cookie-flags, open-cors, server-disclosure
      // the places that pass the setting on to every check
      'core/flow-pass.ts',
      'core/page-pass-state.ts',
      'core/page-pass.ts',
      'core/run-jobs.ts',
      'core/types.ts',
    ]);
  });

  it('apiOrigins is a setting that a report records by value, so that it can be compared (F9b)', () => {
    expect(CONFIG_REFERENCE.find((row) => row.path === 'apiOrigins')).toMatchObject({ report: 'value' });
  });

  it('every perf limit of the config is named for a rule, so that a new one is not forgotten', () => {
    const named = new Set(Object.values(PERF_LIMITS).flat());
    const limits = CONFIG_REFERENCE.map((row) => row.path).filter((path) => path.startsWith('perf.') && path !== 'perf.gateBudgets');
    expect(limits.filter((path) => !named.has(path))).toEqual([]);
  });
});

describe('a title that routes share is fixed only when every one of them was looked at again', () => {
  const shared = F({ source: 'page-basics', rule: 'repeated-title', sharedRoutes: ['/a', '/b'] });
  const earlier = () => run({ routes: ['/a', '/b'], checks: ['page-basics'], findings: [shared] });

  it('is fixed when both routes were loaded and the finding is gone', () => {
    expect(thenResult(earlier(), run({ routes: ['/a', '/b'], checks: ['page-basics'] }))).toEqual({ result: 'fixed' });
  });

  it('is not checked when the run did not load the second route, or could not read it', () => {
    expect(thenResult(earlier(), run({ routes: ['/a'], checks: ['page-basics'] }))).toEqual({ result: 'not-checked', why: 'page' });
    const unread = run({ checks: ['page-basics'], pages: [page('/a', 375), page('/b', 375, { unfinished: ['page-basics'] })] });
    expect(thenResult(earlier(), unread)).toEqual({ result: 'not-checked', why: 'page' });
  });

  it('is not checked when the second route redirected as its spec expects, so no check read it', () => {
    const sentOn = run({ checks: ['page-basics'], pages: [page('/a', 375), page('/b', 375, { redirected: true })] });
    expect(thenResult(earlier(), sentOn)).toEqual({ result: 'not-checked', why: 'page' });
  });

  it('is not checked when the second route landed on the login page', () => {
    const landed = finding({ id: 'p1', source: 'page', route: '/b', landing: true });
    expect(thenResult(earlier(), run({ routes: ['/a', '/b'], checks: ['page-basics'], findings: [landed] }))).toEqual({ result: 'not-checked', why: 'page' });
  });

  it('of dark mode is not checked when the second route was read in light alone', () => {
    const inDark = { ...shared, dark: true as const };
    const then = run({ checks: ['page-basics'], findings: [inDark], pages: [page('/a', 375, { dark: true }), page('/b', 375, { dark: true })] });
    const now = run({ checks: ['page-basics'], pages: [page('/a', 375, { dark: true }), page('/b', 375)] });
    expect(thenResult(then, now)).toEqual({ result: 'not-checked', why: 'page' });
    expect(thenResult(then, run({ checks: ['page-basics'], pages: then.pages }))).toEqual({ result: 'fixed' });
  });

  it('is fixed when the second route landed somewhere else at one width and was read at another', () => {
    const landed = finding({ id: 'p1', source: 'page', route: '/b', landing: true });
    const now = run({ checks: ['page-basics'], findings: [landed], pages: [page('/a', 375), page('/b', 375), page('/b', 1440)] });
    expect(thenResult(earlier(), now)).toEqual({ result: 'fixed' });
  });
});

