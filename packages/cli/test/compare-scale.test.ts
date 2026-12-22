import { describe, expect, it } from 'vitest';
import { compareRuns } from '../src/compare/rule';
import { trendsOf } from '../src/compare/history';
import { finding, page, run } from './compare-fixture';

/**
 * Finding S14: a report.json is somebody else's file, so one run can hold thousands of findings that share a group key, a route or
 * a measured request. The comparison must not copy a list for every finding. The check is the answer, with a margin that a
 * quadratic copy of 60,000 findings cannot meet (put back, these runs took 4 to 14 s; a linear pass takes 0.07 to 0.2 s).
 */
const COUNT = 60_000;
const MARGIN_MS = 2_000;
/** pages of the trend test: the old scan took 94 s for 60,000 pages (measured), so 20,000 is about nine times less; a linear pass takes 0.1 s */
const PAGES = 20_000;

const many = (build: (i: number) => Parameters<typeof finding>[0]) => Array.from({ length: COUNT }, (_, i) => finding({ id: `f${i}`, fingerprint: `fp${i}`, ...build(i) }));

describe('finding S14: the comparison is linear in the number of findings', () => {
  it('60,000 findings of one group key on one route, none of them in the other run: all are fixed, and it is quick', () => {
    const then = run({ findings: many(() => ({ groupKey: 'one-key', subject: null })) });
    const t0 = performance.now();
    const c = compareRuns(then, run());
    expect(performance.now() - t0).toBeLessThan(MARGIN_MS);
    expect(c.fixed.map((p) => p.findings.length)).toEqual([COUNT]);
  });

  it('60,000 findings of one group key in both runs: all are still there, and it is quick', () => {
    const findings = many((i) => ({ groupKey: 'one-key', subject: `s${i % 50}` }));
    const t0 = performance.now();
    const c = compareRuns(run({ findings }), run({ findings: findings.map((f) => ({ ...f, id: `n-${f.id}` })) }));
    expect(performance.now() - t0).toBeLessThan(MARGIN_MS);
    expect(c.fresh).toEqual([]);
    expect(c.fixed).toEqual([]);
    expect(c.still).toBeGreaterThanOrEqual(1);
  });

  it('60,000 slow requests of one route and one request, in every band, in both runs: quick, and no problem is new', () => {
    const slow = many((i) => ({ source: 'perf', rule: i % 2 === 0 ? 'slow-request' : 'slow-api', measured: 'GET /x', groupKey: `gk${i}`, gating: i % 3 === 0 }));
    const t0 = performance.now();
    const c = compareRuns(run({ findings: slow }), run({ findings: slow.map((f) => ({ ...f, id: `n-${f.id}` })) }));
    expect(performance.now() - t0).toBeLessThan(MARGIN_MS);
    expect(c.fresh).toEqual([]);
    expect(c.fixed).toEqual([]);
  });

  it('a history of 20,000 pages with a trend each is read in a pass, with no page listed twice', () => {
    const pages = Array.from({ length: PAGES }, (_, i) => page(`/p${i}`, 375, { lcpMs: 1000 }));
    const chain = [run({ pages }), run({ pages }), run({ pages }), run({ pages }), run({ pages })];
    const t0 = performance.now();
    const { trends, total } = trendsOf(chain.at(-1)!, chain);
    expect(performance.now() - t0).toBeLessThan(MARGIN_MS);
    expect(total).toBeGreaterThan(0);
    expect(new Set(trends.map((t) => `${t.route}|${t.viewport}`)).size).toBe(trends.length);
  });
});
