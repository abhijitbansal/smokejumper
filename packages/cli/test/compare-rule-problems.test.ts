import { describe, expect, it } from 'vitest';
import { compareRuns, type Comparison } from '../src/compare/rule';
import { finding, run, type FindingOver } from './compare-fixture';

/** The lists of a comparison as the page shows them: the ids of the findings of each problem, and the counts. */
const shape = (c: Comparison) => ({
  fresh: c.fresh.map((p) => p.findings.map((f) => f.id)),
  fixed: c.fixed.map((p) => p.findings.map((f) => f.id)),
  gating: c.nowGating.map((p) => p.findings.map((f) => f.id)),
  still: c.still,
  ignored: c.nowIgnored,
  unseen: c.unseen,
  notCompared: c.notCompared,
  notChecked: c.notChecked,
});

/** A request that is slow: the band says which limit it passed, and `measured` what it is, as the digest of a report reads it. */
const request = (id: string, band: 'api' | 'warn' | 'fail', over: FindingOver = {}) =>
  finding({
    id,
    source: 'perf',
    rule: band === 'api' ? 'slow-api' : 'slow-request',
    measured: 'GET /x',
    fingerprint: `fp-${band}-${over.measured ?? 'GET /x'}`,
    groupKey: `gk-${band}-${over.measured ?? 'GET /x'}`,
    gating: band === 'fail',
    ...over,
  });

const both = { routes: ['/a'], widths: [375, 1280] };

describe('finding H2: a new failure of a request that also still warns is listed as failing the run now', () => {
  it('warns at 375 then; warns at 375 and fails at 1280 now', () => {
    const then = run({ ...both, findings: [request('w', 'warn', { viewports: [375] })] });
    const now = run({ ...both, findings: [request('w2', 'warn', { viewports: [375] }), request('f', 'fail', { viewports: [1280] })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [['f']], fresh: [], fixed: [], still: 1 });
  });

  it('control: a request that fails at one width and warns at the other, in both runs, fails the run in both: nothing is new', () => {
    const findings = [request('w', 'warn', { viewports: [375] }), request('f', 'fail', { viewports: [1280] })];
    expect(shape(compareRuns(run({ ...both, findings }), run({ ...both, findings })))).toMatchObject({ gating: [], fresh: [], fixed: [], still: 1 });
  });
});

describe('finding M3 and M11: the bands of one request that a run reports at once are one problem in that run', () => {
  it('a warning at 375 and a failure at 1280 of one request, both gone: one problem is fixed, not two', () => {
    const then = run({ ...both, findings: [request('w', 'warn', { viewports: [375] }), request('f', 'fail', { viewports: [1280] })] });
    expect(shape(compareRuns(then, run(both)))).toMatchObject({ fixed: [['w', 'f']], still: 0 });
  });

  it('control: the same band of two other requests is two problems', () => {
    const then = run({ ...both, findings: [request('g', 'warn', { measured: 'GET /x' }), request('p', 'warn', { measured: 'POST /x' })] });
    expect(compareRuns(then, run(both)).fixed).toHaveLength(2);
  });
});

describe('finding M1: the method and the host are part of what was measured', () => {
  it('then GET /x and POST /x were slow, now only POST /x: the GET is fixed, the POST is still there', () => {
    const then = run({ ...both, findings: [request('g', 'warn', { measured: 'GET /x' }), request('p', 'warn', { measured: 'POST /x' })] });
    const now = run({ ...both, findings: [request('p2', 'warn', { measured: 'POST /x' })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ fixed: [['g']], still: 1, fresh: [] });
  });

  it('then GET /x warned, now POST /x fails: the POST is a new problem, and the GET is fixed', () => {
    const then = run({ ...both, findings: [request('g', 'warn', { measured: 'GET /x' })] });
    const now = run({ ...both, findings: [request('p', 'fail', { measured: 'POST /x' })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ fresh: [['p']], fixed: [['g']], gating: [], still: 0 });
  });

  it('then GET /x warned, now GET /x warns and POST /x fails: the failure is new', () => {
    const then = run({ ...both, findings: [request('g', 'warn', { measured: 'GET /x' })] });
    const now = run({ ...both, findings: [request('g2', 'warn', { measured: 'GET /x' }), request('p', 'fail', { measured: 'POST /x' })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ fresh: [['p']], still: 1, fixed: [] });
  });

  it('the same path on another host is another request', () => {
    const then = run({ ...both, findings: [request('a', 'warn', { measured: 'GET api.one.test/x' })] });
    const now = run({ ...both, findings: [request('b', 'fail', { measured: 'GET api.two.test/x' })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ fresh: [['b']], fixed: [['a']], gating: [], still: 0 });
  });
});

describe('finding M2: "fails the run now, and did not then" is decided for the problem, not for a pair of findings', () => {
  it('then a warning at 375 and a failure at 1280, now a failure at both: it failed then, so it is not listed, and it counts once', () => {
    const then = run({ ...both, findings: [request('w', 'warn', { viewports: [375] }), request('f', 'fail', { viewports: [1280] })] });
    const now = run({ ...both, findings: [request('f2', 'fail', { viewports: [375, 1280] })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [], still: 1, fresh: [], fixed: [] });
  });

  it('one problem on two routes that failed on /a then and fails on /a and /b now, where /b was a baseline finding: not listed', () => {
    const routes = ['/a', '/b'];
    const then = run({ routes, findings: [finding({ id: 'a', route: '/a', gating: true }), finding({ id: 'b', route: '/b', status: 'baseline', gating: false })] });
    const now = run({ routes, findings: [finding({ id: 'a2', route: '/a', gating: true }), finding({ id: 'b2', route: '/b', gating: true })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [], still: 1 });
  });

  it('control: a problem that did not fail on any route then and fails on one now is listed, with the findings that fail', () => {
    const routes = ['/a', '/b'];
    const then = run({ routes, findings: [finding({ id: 'a', route: '/a', gating: false }), finding({ id: 'b', route: '/b', gating: false })] });
    const now = run({ routes, findings: [finding({ id: 'a2', route: '/a', gating: true }), finding({ id: 'b2', route: '/b', gating: false })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [['a2']], still: 1 });
  });
});

describe('finding M3: slow-api is the lowest band of the same request', () => {
  it('a request that took 2 s then (slow-api) and 11 s now (slow-request fail) is still there and fails the run now', () => {
    const then = run({ ...both, findings: [request('a', 'api')] });
    const now = run({ ...both, findings: [request('f', 'fail')] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [['f']], fresh: [], fixed: [], still: 1 });
  });

  it('and the other way round it is still there, not fixed and new', () => {
    const then = run({ ...both, findings: [request('f', 'fail')] });
    const now = run({ ...both, findings: [request('a', 'api')] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [], fresh: [], fixed: [], still: 1 });
  });

  it('control: slow-api of another request is another problem', () => {
    const then = run({ ...both, findings: [request('a', 'api', { measured: 'GET /x' })] });
    const now = run({ ...both, findings: [request('b', 'warn', { measured: 'GET /y' })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ fixed: [['a']], fresh: [['b']], still: 0 });
  });
});

describe('finding M4: a problem with an unsuppressed finding in both runs is still there, never fixed and never new', () => {
  const routes = ['/a', '/b'];

  it('one defect on /a then and on /b now, both routes loaded in both runs', () => {
    const then = run({ routes, findings: [finding({ id: 'a', route: '/a' })] });
    const now = run({ routes, findings: [finding({ id: 'b', route: '/b', fingerprint: 'fp-b' })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ fixed: [], fresh: [], still: 1, unseen: 0, notChecked: 0 });
  });

  it('when the earlier run did not load /b it is still there, not fixed and not seen before', () => {
    const then = run({ routes: ['/a'], findings: [finding({ id: 'a', route: '/a' })] });
    const now = run({ routes, findings: [finding({ id: 'b', route: '/b', fingerprint: 'fp-b' })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ fixed: [], fresh: [], still: 1, unseen: 0 });
  });

  it('a problem the earlier run had and this run ignores everywhere is ignored now, and is not still there (control)', () => {
    const then = run({ routes, findings: [finding({ id: 'a', route: '/a' })] });
    const now = run({ routes, findings: [finding({ id: 'a2', route: '/a', status: 'suppressed' })] });
    expect(shape(compareRuns(then, now))).toMatchObject({ ignored: 1, still: 0, fixed: [] });
  });
});

describe('R6a: a page that now fails at a width is listed only when the earlier run loaded the page at that width', () => {
  const slowLoad = (id: string, gating: boolean, viewports: number[]) =>
    finding({ id, source: 'perf', rule: 'slow-load', measured: '', gating, viewports, fingerprint: 'fp-slow-load', groupKey: 'gk-slow-load' });

  it('the earlier run loaded / at 375 only, and it warned there; now / fails at 1440: the earlier run did not look there, so it is not listed', () => {
    const then = run({ routes: ['/a'], widths: [375], findings: [slowLoad('w', false, [375])] });
    const now = run({ routes: ['/a'], widths: [375, 1440], findings: [slowLoad('f', true, [1440])] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [], still: 1 });
  });

  it('the earlier run loaded / at both widths and it warned at 375 only; now / fails at 1440: listed (control)', () => {
    const then = run({ routes: ['/a'], widths: [375, 1440], findings: [slowLoad('w', false, [375])] });
    const now = run({ routes: ['/a'], widths: [375, 1440], findings: [slowLoad('f', true, [1440])] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [['f']], still: 1 });
  });

  it('the earlier run warned at 375 and / fails at 375 now: listed (control)', () => {
    const then = run({ routes: ['/a'], widths: [375], findings: [slowLoad('w', false, [375])] });
    const now = run({ routes: ['/a'], widths: [375], findings: [slowLoad('f', true, [375])] });
    expect(shape(compareRuns(then, now))).toMatchObject({ gating: [['f']], still: 1 });
  });
});
