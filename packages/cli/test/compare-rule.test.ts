import { describe, expect, it } from 'vitest';
import { classify, compareRuns } from '../src/compare/rule';
import type { RunRec } from '../src/compare/record';
import { ALL_CHECKS, finding, flow, page, run, type FindingOver } from './compare-fixture';

/** The result of the earlier finding `id`, and why it was not looked for when it was not. */
function thenResult(then: RunRec, now: RunRec, id: string): { result: string; why?: string } {
  const outcome = classify(then, now).before.find((o) => o.finding.id === id);
  if (outcome === undefined) throw new Error(`no earlier finding ${id}`);
  return outcome.why === undefined ? { result: outcome.result } : { result: outcome.result, why: outcome.why };
}

function nowResult(then: RunRec, now: RunRec, id: string): { result: string; why?: string } {
  const outcome = classify(then, now).after.find((o) => o.finding.id === id);
  if (outcome === undefined) throw new Error(`no finding ${id} of this run in the new results`);
  return outcome.why === undefined ? { result: outcome.result } : { result: outcome.result, why: outcome.why };
}

const F = (over: Parameters<typeof finding>[0] = {}) => finding({ id: 'f1', ...over });

describe('a finding of the earlier run: one result, read only from what the two runs recorded', () => {
  const same = { routes: ['/a'], widths: [375] };

  it.each<[string, () => [RunRec, RunRec], { result: string; why?: string }]>([
    ['it is in both runs: still there', () => [run({ ...same, findings: [F()] }), run({ ...same, findings: [F()] })], { result: 'still' }],
    ['it is gone and this run loaded the page and ran the check: fixed', () => [run({ ...same, findings: [F()] }), run({ ...same })], { result: 'fixed' }],
    [
      'it is in both runs and this run suppressed it: ignored now, never fixed',
      () => [run({ ...same, findings: [F()] }), run({ ...same, findings: [F({ status: 'suppressed' })] })],
      { result: 'ignored' },
    ],
    // 14: a draft spec's page keeps no `incomplete`, so `unfinished` is all there is
    [
      'finding 14: the check did not finish on the page (unfinished): not checked',
      () => [run({ ...same, findings: [F({ source: 'a11y' })] }), run({ ...same, pageOver: { unfinished: ['a11y'] } })],
      { result: 'not-checked', why: 'page' },
    ],
    [
      'finding 14: another check that did not finish on the page does not hide the fix (control)',
      () => [run({ ...same, findings: [F({ source: 'a11y' })] }), run({ ...same, pageOver: { unfinished: ['perf'] } })],
      { result: 'fixed' },
    ],
    // 15: the record of what ran
    [
      'finding 15: the check is not in this run looked.checks: not checked',
      () => [run({ ...same, findings: [F({ source: 'security', rule: 'cookie-flags' })] }), run({ ...same, checks: ALL_CHECKS.filter((c) => c !== 'security') })],
      { result: 'not-checked', why: 'check' },
    ],
    // 16: a rule that --dev-server or the config turned off
    [
      'finding 16: the rule is in this run rulesOff: not checked',
      () => [run({ ...same, findings: [F({ source: 'perf', rule: 'unused-js' })] }), run({ ...same, rulesOff: ['unused-js'] })],
      { result: 'not-checked', why: 'rule' },
    ],
    [
      'finding 16: one part of a rule is off (missing-headers:content-security-policy): a finding of that part is not checked',
      () => [
        run({ ...same, findings: [F({ source: 'security', rule: 'missing-headers', subject: 'content-security-policy' })] }),
        run({ ...same, rulesOff: ['missing-headers:content-security-policy'] }),
      ],
      { result: 'not-checked', why: 'rule' },
    ],
    [
      'finding 16: the same rule with another part is not off (control)',
      () => [
        run({ ...same, findings: [F({ source: 'security', rule: 'missing-headers', subject: 'x-content-type-options' })] }),
        run({ ...same, rulesOff: ['missing-headers:content-security-policy'] }),
      ],
      { result: 'fixed' },
    ],
    // 17 and 23: a list was cut
    [
      'finding 17: a page of the route in this run names the rule in capped: not compared',
      () => [run({ ...same, findings: [F({ source: 'a11y', rule: 'color-contrast' })] }), run({ ...same, pageOver: { capped: ['color-contrast'] } })],
      { result: 'not-compared' },
    ],
    [
      'finding 17: a page of the route in the earlier run names the rule in capped: not compared',
      () => [run({ ...same, pageOver: { capped: ['color-contrast'] }, findings: [F({ source: 'a11y', rule: 'color-contrast' })] }), run({ ...same })],
      { result: 'not-compared' },
    ],
    [
      'finding 17: the finding itself says nodes of it were omitted: not compared',
      () => [run({ ...same, findings: [F({ source: 'a11y', rule: 'color-contrast', omitted: true })] }), run({ ...same })],
      { result: 'not-compared' },
    ],
    [
      'finding 21: the finding lists as many addresses as the report keeps: not compared',
      () => [run({ ...same, findings: [F({ pathsCut: true })] }), run({ ...same })],
      { result: 'not-compared' },
    ],
    [
      'finding 23: the check answered from part of its data (its own id in capped): not compared',
      () => [run({ ...same, findings: [F({ source: 'security', rule: 'secret-in-page' })] }), run({ ...same, pageOver: { capped: ['security'] } })],
      { result: 'not-compared' },
    ],
    [
      'finding 17: a mark for another rule does not hide the fix (control)',
      () => [run({ ...same, findings: [F({ source: 'a11y', rule: 'color-contrast' })] }), run({ ...same, pageOver: { capped: ['image-alt'] } })],
      { result: 'fixed' },
    ],
    // 18: flows
    [
      'finding 18: the earlier run had a finished flow of the route and width and this run skipped it: not checked',
      () => [run({ ...same, findings: [F()], flows: [flow('/a', 375)] }), run({ ...same, flows: [flow('/a', 375, { finished: false })] })],
      { result: 'not-checked', why: 'flow' },
    ],
    [
      'finding 18: this run finished a flow of the route and width too: fixed (control)',
      () => [run({ ...same, findings: [F()], flows: [flow('/a', 375)] }), run({ ...same, flows: [flow('/a', 375)] })],
      { result: 'fixed' },
    ],
    [
      'finding 19: a flow finding whose flow did not finish in this run: not checked',
      () => [
        run({ ...same, findings: [F({ source: 'flow', flowId: 'checkout' })], flows: [flow('/a', 375)] }),
        run({ ...same, flows: [flow('/a', 375, { finished: false })] }),
      ],
      { result: 'not-checked', why: 'flow' },
    ],
    [
      'finding 19: a flow finding whose flow finished in this run and now passes: fixed',
      () => [run({ ...same, findings: [F({ source: 'flow', flowId: 'checkout' })], flows: [flow('/a', 375)] }), run({ ...same, flows: [flow('/a', 375)] })],
      { result: 'fixed' },
    ],
    [
      'finding 19: the same flow failing at another step (another fingerprint) is still there, not fixed and new',
      () => [
        run({ ...same, findings: [F({ source: 'flow', flowId: 'checkout', fingerprint: 'fp-step-2' })], flows: [flow('/a', 375)] }),
        run({ ...same, findings: [F({ id: 'f2', source: 'flow', flowId: 'checkout', fingerprint: 'fp-step-4' })], flows: [flow('/a', 375)] }),
      ],
      { result: 'still' },
    ],
    // 20: every width
    [
      'finding 20: found at 375 and 1440, this run loaded only 375: not checked at the width it did not load',
      () => [run({ routes: ['/a'], widths: [375, 1440], findings: [F({ viewports: [375, 1440] })] }), run({ routes: ['/a'], widths: [375] })],
      { result: 'not-checked', why: 'width' },
    ],
    [
      'finding 20: this run loaded both widths: fixed (control)',
      () => [run({ routes: ['/a'], widths: [375, 1440], findings: [F({ viewports: [375, 1440] })] }), run({ routes: ['/a'], widths: [375, 1440] })],
      { result: 'fixed' },
    ],
    // 21: a route is not a page
    [
      'finding 21: found at /products/7, this run loaded the route at /products/3 only: not checked',
      () => [
        run({ pages: [page('/products/[id]', 375, { path: '/products/7' })], findings: [F({ route: '/products/[id]', paths: ['/products/7'] })] }),
        run({ pages: [page('/products/[id]', 375, { path: '/products/3' })] }),
      ],
      { result: 'not-checked', why: 'page' },
    ],
    [
      'finding 21: this run loaded the route at the path the finding was seen at: fixed (control)',
      () => [
        run({ pages: [page('/products/[id]', 375, { path: '/products/7' })], findings: [F({ route: '/products/[id]', paths: ['/products/7'] })] }),
        run({ pages: [page('/products/[id]', 375, { path: '/products/7' })] }),
      ],
      { result: 'fixed' },
    ],
    // 22: the page answered an error
    [
      'finding 22: the page answered 500 in this run: not checked',
      () => [run({ ...same, findings: [F()] }), run({ ...same, pageOver: { ok: false } })],
      { result: 'not-checked', why: 'page' },
    ],
    [
      'the page was skipped in this run (time budget): not checked',
      () => [run({ ...same, findings: [F()] }), run({ ...same, pageOver: { skipped: true } })],
      { result: 'not-checked', why: 'page' },
    ],
    [
      'the route was not loaded at all in this run: not checked',
      () => [run({ routes: ['/a', '/b'], findings: [F({ route: '/b', paths: ['/b'] })] }), run({ routes: ['/a'] })],
      { result: 'not-checked', why: 'page' },
    ],
    [
      'this run has a page finding for the route and width (it did not load as it should): not checked',
      () => [run({ ...same, findings: [F()] }), run({ ...same, findings: [finding({ id: 'p1', source: 'page', route: '/a', gating: true })] })],
      { result: 'not-checked', why: 'page' },
    ],
    // 24: sign-in and http access
    [
      'finding 24: this run crawled signed in and the earlier one did not: not checked',
      () => [run({ ...same, findings: [F()] }), run({ ...same, crawlAuth: 'admin' })],
      { result: 'not-checked', why: 'auth' },
    ],
    [
      'finding 24: the earlier run sent headers or credentials and this one did not: not checked',
      () => [run({ ...same, httpAccess: true, findings: [F()] }), run({ ...same })],
      { result: 'not-checked', why: 'http-access' },
    ],
  ])('%s', (_name, build, expected) => {
    const [then, now] = build();
    expect(thenResult(then, now, 'f1')).toEqual(expected);
  });

  it('a finding the earlier run suppressed has no result: it was not a problem then', () => {
    const then = run({ ...same, findings: [F({ status: 'suppressed' })] });
    expect(classify(then, run({ ...same })).before).toEqual([]);
  });

  it('finding 25: a finding that did not fail the run then and does now is still there and fails the run now', () => {
    const then = run({ ...same, findings: [F({ status: 'baseline', gating: false })] });
    const now = run({ ...same, findings: [F({ gating: true })] });
    const outcome = classify(then, now).before[0];
    expect(outcome).toMatchObject({ result: 'still', nowGating: true });
    expect(compareRuns(then, now).nowGating.map((p) => p.findings.map((f) => f.id))).toEqual([['f1']]);
  });

  it('a finding that failed the run then and still does is not "fails now" (control)', () => {
    const outcome = classify(run({ ...same, findings: [F({ gating: true })] }), run({ ...same, findings: [F({ gating: true })] })).before[0];
    expect(outcome).toMatchObject({ result: 'still', nowGating: false });
  });

  describe('a page or a request that was slow, and is past another limit now', () => {
    const warn = (over: FindingOver = {}) => F({ source: 'perf', rule: 'slow-load', measured: '', fingerprint: 'fp-warn', groupKey: 'gk-warn', ...over });
    const fail = (over: FindingOver = {}) => F({ id: 'f2', source: 'perf', rule: 'slow-load', measured: '', fingerprint: 'fp-fail', groupKey: 'gk-fail', gating: true, ...over });

    it('is still there and fails the run now, and is neither fixed nor new', () => {
      const comparison = compareRuns(run({ ...same, findings: [warn()] }), run({ ...same, findings: [fail()] }));
      expect(comparison).toMatchObject({ still: 1, fixed: [], fresh: [] });
      expect(comparison.nowGating.map((p) => p.findings.map((f) => f.id))).toEqual([['f2']]);
    });

    it('is still there when it only warns now', () => {
      const comparison = compareRuns(run({ ...same, findings: [fail()] }), run({ ...same, findings: [warn()] }));
      expect(comparison).toMatchObject({ still: 1, fixed: [], fresh: [], nowGating: [] });
    });

    it('is not called fixed at the width where it warned, when one finding fails at every width now', () => {
      const then = run({ ...same, findings: [warn({ viewports: [375] }), fail({ viewports: [1440] })] });
      const comparison = compareRuns(then, run({ ...same, findings: [fail({ viewports: [375, 1440] })] }));
      expect(comparison).toMatchObject({ fixed: [], fresh: [] });
    });

    it('is not called new at the width where it only warns now, when it failed at every width before', () => {
      const now = run({ ...same, findings: [warn({ viewports: [375] }), fail({ viewports: [1440] })] });
      const comparison = compareRuns(run({ ...same, findings: [fail({ viewports: [375, 1440] })] }), now);
      expect(comparison).toMatchObject({ fixed: [], fresh: [] });
    });

    it('is new when the warning was suppressed: an accepted warning does not cover a failure', () => {
      const comparison = compareRuns(run({ ...same, findings: [warn({ status: 'suppressed' })] }), run({ ...same, findings: [fail()] }));
      expect(comparison.fresh.map((p) => p.groupKey)).toEqual(['gk-fail']);
    });

    it.each([
      ['another request', { rule: 'slow-request', measured: '/api/a' }, { rule: 'slow-request', measured: '/api/b' }],
      ['another rule', { rule: 'slow-request' }, {}],
      ['another route', { route: '/b' }, {}],
    ])('%s is another problem (control)', (_name, before, after) => {
      const comparison = compareRuns(run({ ...same, findings: [warn(before)], pages: [page('/a', 375), page('/b', 375)] }), run({ ...same, findings: [fail(after)], pages: [page('/a', 375), page('/b', 375)] }));
      expect(comparison).toMatchObject({ still: 0, nowGating: [] });
      expect(comparison.fresh).toHaveLength(1);
      expect(comparison.fixed).toHaveLength(1);
    });
  });

  it('finding 31: a finding whose route was renamed, at the same address path and with the same group key, is still there', () => {
    const then = run({ pages: [page('/p/7', 375, { path: '/p/7' })], findings: [F({ route: '/p/7', paths: ['/p/7'], fingerprint: 'fp-old' })] });
    const now = run({ pages: [page('/p/[id]', 375, { path: '/p/7' })], findings: [F({ id: 'f2', route: '/p/[id]', paths: ['/p/7'], fingerprint: 'fp-new' })] });
    expect(thenResult(then, now, 'f1')).toEqual({ result: 'still' });
    expect(classify(then, now).after).toEqual([]);
  });

  it('finding 31: the same group key at another address path is not the same finding (control)', () => {
    const then = run({ pages: [page('/p/7', 375, { path: '/p/7' })], findings: [F({ route: '/p/7', paths: ['/p/7'], fingerprint: 'fp-old' })] });
    const now = run({ pages: [page('/p/[id]', 375, { path: '/p/9' })], findings: [F({ id: 'f2', route: '/p/[id]', paths: ['/p/9'], fingerprint: 'fp-new' })] });
    expect(thenResult(then, now, 'f1').result).not.toBe('still');
    expect(classify(then, now).after.map((o) => o.finding.id)).toEqual(['f2']);
  });
});

describe('a finding only this run has: new, not seen before, or not compared', () => {
  const same = { routes: ['/a'], widths: [375] };

  it.each<[string, () => [RunRec, RunRec], { result: string; why?: string }]>([
    ['the earlier run loaded the page and ran the check: new', () => [run({ ...same }), run({ ...same, findings: [F()] })], { result: 'fresh' }],
    [
      'the earlier run did not have the check on: not seen before',
      () => [run({ ...same, checks: ALL_CHECKS.filter((c) => c !== 'security') }), run({ ...same, findings: [F({ source: 'security', rule: 'cookie-flags' })] })],
      { result: 'unseen', why: 'check' },
    ],
    [
      'the earlier run left the rule off (a --dev-server run): not seen before',
      () => [run({ ...same, rulesOff: ['missing-headers:content-security-policy'] }), run({ ...same, findings: [F({ source: 'security', rule: 'missing-headers', subject: 'content-security-policy' })] })],
      { result: 'unseen', why: 'rule' },
    ],
    [
      'the earlier run never loaded the route: not seen before',
      () => [run({ routes: ['/b'] }), run({ ...same, findings: [F()] })],
      { result: 'unseen', why: 'page' },
    ],
    [
      'a list was cut in the earlier run for the rule: not compared',
      () => [run({ ...same, pageOver: { capped: ['color-contrast'] } }), run({ ...same, findings: [F({ source: 'a11y', rule: 'color-contrast' })] })],
      { result: 'not-compared' },
    ],
    [
      'the earlier run did not sign in as this one did: not seen before',
      () => [run({ ...same }), run({ ...same, crawlAuth: 'admin', findings: [F()] })],
      { result: 'unseen', why: 'auth' },
    ],
  ])('%s', (_name, build, expected) => {
    const [then, now] = build();
    expect(nowResult(then, now, 'f1')).toEqual(expected);
  });

  it('a finding that the earlier run had suppressed and this run does not is new: the earlier run did look for it', () => {
    const then = run({ ...same, findings: [F({ status: 'suppressed' })] });
    const now = run({ ...same, findings: [F()] });
    expect(nowResult(then, now, 'f1')).toEqual({ result: 'fresh' });
  });
});

describe('problems, not findings (a defect on three routes is one)', () => {
  const routes = ['/a', '/b', '/c'];
  const onRoutes = (rs: readonly string[], over: Parameters<typeof finding>[0] = {}) =>
    rs.map((route) => finding({ id: `f${route}`, route, paths: [route], viewports: [375], ...over }));

  it('a problem is fixed only when every one of its findings is fixed', () => {
    const then = run({ routes, findings: onRoutes(routes) });
    const comparison = compareRuns(then, run({ routes }));
    expect(comparison.fixed.map((p) => [p.groupKey, p.findings.length])).toEqual([['gk|console||', 3]]);
    expect(comparison.still).toBe(0);
  });

  it('a problem with one finding left is still there, and is not fixed', () => {
    const then = run({ routes, findings: onRoutes(routes) });
    const now = run({ routes, findings: onRoutes(['/c']) });
    const comparison = compareRuns(then, now);
    expect(comparison.fixed).toEqual([]);
    expect(comparison.still).toBe(1);
  });

  it('a problem that was there on one route and now is on three is still there, and is not new', () => {
    const then = run({ routes, findings: onRoutes(['/a']) });
    const comparison = compareRuns(then, run({ routes, findings: onRoutes(routes) }));
    expect(comparison.fresh).toEqual([]);
    expect(comparison.still).toBe(1);
  });

  it('a problem on three routes that is new is one problem with three findings', () => {
    const comparison = compareRuns(run({ routes }), run({ routes, findings: onRoutes(routes) }));
    expect(comparison.fresh.map((p) => [p.groupKey, p.findings.map((f) => f.route), p.level])).toEqual([['gk|console||', ['/a', '/b', '/c'], 'should']]);
  });

  it('a problem whose findings are not all looked for is not fixed: one is gone and checked, one is not checked', () => {
    const then = run({ routes: ['/a', '/b'], findings: onRoutes(['/a', '/b']) });
    const now = run({ routes: ['/a'] });
    const comparison = compareRuns(then, now);
    expect(comparison.fixed).toEqual([]);
    expect(comparison.notChecked).toBe(1);
  });

  it('a problem that is only in a cut list is counted as not compared, once, and is neither fixed nor new', () => {
    const then = run({ routes, pageOver: { capped: ['console'] }, findings: onRoutes(['/a', '/b']) });
    const now = run({ routes, pageOver: { capped: ['console'] }, findings: onRoutes(['/c']) });
    const comparison = compareRuns(then, now);
    expect([comparison.fixed.length, comparison.fresh.length, comparison.notCompared]).toEqual([0, 0, 1]);
  });

  it('a problem with a finding on a route the earlier run did not load is not new, though its other finding is (found by the property test)', () => {
    const then = run({ routes: ['/a'] });
    const comparison = compareRuns(then, run({ routes: ['/a', '/b'], findings: onRoutes(['/a', '/b']) }));
    expect(comparison.fresh).toEqual([]);
    expect(comparison.unseen).toBe(1);
  });

  it('a problem the earlier run did not look for counts as not seen before', () => {
    const comparison = compareRuns(run({ routes, checks: ['a11y'] }), run({ routes, findings: onRoutes(routes) }));
    expect([comparison.unseen, comparison.fresh.length]).toEqual([1, 0]);
  });

  it('a problem that this run ignores is counted as ignored now and not as still there', () => {
    const then = run({ routes, findings: onRoutes(['/a']) });
    const now = run({ routes, findings: onRoutes(['/a'], { status: 'suppressed' }) });
    const comparison = compareRuns(then, now);
    expect([comparison.nowIgnored, comparison.still]).toEqual([1, 0]);
  });

  it('the level of a problem is the highest of its findings: one that fails the run makes it must fix', () => {
    const findings = [finding({ id: 'g1', route: '/a', paths: ['/a'], gating: true }), finding({ id: 'g2', route: '/b', paths: ['/b'], severity: 'low' })];
    const comparison = compareRuns(run({ routes }), run({ routes, findings }));
    expect(comparison.fresh[0]?.level).toBe('must');
  });
});
