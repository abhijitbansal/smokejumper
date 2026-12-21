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

describe('finding M5: a limit that differs between the runs hides a perf finding that is gone, so it is not fixed', () => {
  const perf = (rule: string, over: Parameters<typeof finding>[0] = {}) => F({ source: 'perf', rule, ...over });
  const settings = (entries: Array<[string, string]>) => ({ settings: new Map(entries) });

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
    ['a console finding does not read apiOrigins: fixed (control)', () => [run({ ...same, findings: [F({ source: 'console' })], ...settings([['apiOrigins', '[]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['the same apiOrigins in both runs: fixed (control)', () => [run({ ...same, findings: [F({ source: 'failed-requests' })], ...settings([['apiOrigins', '["https://api.test"]']]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['apiOrigins that only one run recorded does not count: fixed (control)', () => [run({ ...same, findings: [F({ source: 'failed-requests' })], ...settings([]) }), run({ ...same, ...settings([['apiOrigins', '["https://api.test"]']]) })], 'fixed'],
    ['a budget rule when one run is a crawl and the other is not', () => [run({ ...same, findings: [perf('budget-lcp')] }), run({ ...same, crawl: true })], 'not-compared'],
    ['a budget rule when both runs are crawls: fixed (control)', () => [run({ ...same, crawl: true, findings: [perf('budget-lcp')] }), run({ ...same, crawl: true })], 'fixed'],
    ['a budget rule when neither is a crawl: fixed (control)', () => [run({ ...same, findings: [perf('budget-lcp')] }), run({ ...same })], 'fixed'],
    ['the same limits in both runs: fixed (control)', () => [run({ ...same, findings: [perf('large-js')], ...settings([['perf.largeJsKb', '300']]) }), run({ ...same, ...settings([['perf.largeJsKb', '300']]) })], 'fixed'],
    ['a limit of another rule that differs: fixed (control)', () => [run({ ...same, findings: [perf('large-js')], ...settings([['perf.heavyPageKb', '3072']]) }), run({ ...same, ...settings([['perf.heavyPageKb', '1']]) })], 'fixed'],
    ['a limit that only one run recorded does not count: fixed (control)', () => [run({ ...same, findings: [perf('large-js')], ...settings([]) }), run({ ...same, ...settings([['perf.largeJsKb', '900']]) })], 'fixed'],
    ['a run that stored no settings does not count: fixed (control)', () => [run({ ...same, findings: [perf('large-js')] }), run({ ...same, ...settings([['perf.largeJsKb', '900']]) })], 'fixed'],
    ['perf.gateBudgets changes whether a finding fails the run, not whether it is there: fixed (control)', () => [run({ ...same, findings: [perf('budget-lcp')], ...settings([['perf.gateBudgets', 'false']]) }), run({ ...same, ...settings([['perf.gateBudgets', 'true']]) })], 'fixed'],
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

  it('apiOrigins is a setting that a report records by value, so that it can be compared (F9b)', () => {
    expect(CONFIG_REFERENCE.find((row) => row.path === 'apiOrigins')).toMatchObject({ report: 'value' });
  });

  it('every perf limit of the config is named for a rule, so that a new one is not forgotten', () => {
    const named = new Set(Object.values(PERF_LIMITS).flat());
    const limits = CONFIG_REFERENCE.map((row) => row.path).filter((path) => path.startsWith('perf.') && path !== 'perf.gateBudgets');
    expect(limits.filter((path) => !named.has(path))).toEqual([]);
  });
});
