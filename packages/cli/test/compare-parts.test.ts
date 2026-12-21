import { describe, expect, it } from 'vitest';
import { COMPARE_CONFIG_MAX, COMPARE_LIST_MAX, COMPARE_MESSAGE_MAX, HISTORY_MAX, TRENDS_MAX } from '@smokejumper/report';
import { historyOf, medianOf, trendsOf } from '../src/compare/history';
import { configRows, notCheckedOf, notesOf, toolChanged } from '../src/compare/notes';
import { measuresOfRec, pageChanges, type Measure } from '../src/compare/pages';
import { recordOf } from '../src/compare/record';
import { problemRows } from '../src/compare/rows';
import { compareRuns, type Problem } from '../src/compare/rule';
import { finding, flow, page, run } from './compare-fixture';
import { overflow, reportOn } from './compare-world';

const measure = (path: string, lcpMs: number | null, transferBytes: number | null, viewport = 375): Measure => ({ route: path, path, viewport, lcpMs, transferBytes });

describe('the digest of a finding with a limit band says what was measured', () => {
  it.each([
    ['a request: its method and path, the names of the query with their values folded (finding M1: the method is part of it; F8: so are the query names)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a?ms=7000' }, 'GET /api/a?ms=*'],
    ['the page itself', { ruleId: 'slow-load', band: 'fail' }, ''],
    ['a finding with no band', { ruleId: 'heavy-page', url: 'http://localhost:3000/a' }, null],
  ])('%s', (_name, details, measured) => {
    const report = reportOn({ day: 1, findings: [overflow(1, { source: 'perf', message: 'GET /api/a took 7.0 s (over 5 s)', details })] });
    expect(recordOf(report).findings.map((f) => f.measured)).toEqual([measured]);
  });
});

describe('slower and faster use the limits of analyze, in both directions', () => {
  it('LCP: more than 30 percent and more than 300 ms is slower, and the same pair swapped is faster', () => {
    const grew = pageChanges([measure('/a', 1400, null)], [measure('/a', 1000, null)]);
    expect(grew.slower.rows.map((r) => [r.path, r.changed])).toEqual([['/a', ['lcp']]]);
    expect(grew.faster.total).toBe(0);
    const shrank = pageChanges([measure('/a', 1000, null)], [measure('/a', 1400, null)]);
    expect(shrank.faster.rows.map((r) => [r.path, r.changed])).toEqual([['/a', ['lcp']]]);
    expect(shrank.slower.total).toBe(0);
  });

  it.each([
    ['300 ms exactly is not more than 300 ms', 1300, 1000, false],
    ['31 percent but only 200 ms is under the floor', 800, 612, false],
    ['more than 300 ms but 30 percent exactly is not more than 30 percent', 2600, 2000, false],
    ['301 ms and 30.1 percent is slower', 1301, 1000, true],
  ])('%s', (_name, now, then, slower) => {
    expect(pageChanges([measure('/a', now, null)], [measure('/a', then, null)]).slower.total).toBe(slower ? 1 : 0);
  });

  it('transfer: more than 25 percent and more than 100 KB is slower; the row names the metric that moved', () => {
    const kb = 1024;
    const heavy = pageChanges([measure('/a', 1000, 500 * kb)], [measure('/a', 1000, 300 * kb)]);
    expect(heavy.slower.rows[0]?.changed).toEqual(['transfer']);
    expect(heavy.slower.rows[0]).toMatchObject({ before: { lcpMs: 1000, transferBytes: 300 * kb }, now: { lcpMs: 1000, transferBytes: 500 * kb } });
    expect(pageChanges([measure('/a', 1000, 360 * kb)], [measure('/a', 1000, 300 * kb)]).slower.total).toBe(0);
  });

  it('a page only one run has, or a value only one run has, is never a change', () => {
    expect(pageChanges([measure('/a', 5000, null)], [measure('/b', 100, null)])).toEqual({ slower: { rows: [], total: 0 }, faster: { rows: [], total: 0 } });
    expect(pageChanges([measure('/a', 5000, null)], [measure('/a', null, null)]).slower.total).toBe(0);
  });

  it('the same path at another width is another page', () => {
    expect(pageChanges([measure('/a', 5000, null, 1440)], [measure('/a', 1000, null, 375)]).slower.total).toBe(0);
  });

  it('lists the biggest increase first and cuts at 20 rows while the total counts them all', () => {
    const now = Array.from({ length: 25 }, (_, i) => measure(`/p${String(i).padStart(2, '0')}`, 2000 + i * 100, null));
    const then = now.map((m) => measure(m.path, 1000, null));
    const { slower } = pageChanges(now, then);
    expect(slower.total).toBe(25);
    expect(slower.rows).toHaveLength(COMPARE_LIST_MAX);
    expect(slower.rows[0]?.path).toBe('/p24');
  });

  it('measures of a digest: page passes that ran, with LCP, and no transfer (that needs the request log)', () => {
    const rec = run({ pages: [page('/a', 375, { lcpMs: 900 }), page('/b', 375, { skipped: true }), page('/c', 375, { kind: 'flows' })] });
    expect(measuresOfRec(rec)).toEqual([measure('/a', 900, null)]);
  });
});

describe('the history and the trend of a page', () => {
  const at = (n: number, lcps: number[], over: Parameters<typeof run>[0] = {}) =>
    run({ runId: `2026120${n}-090000-a1b2`, ref: `2026120${n}-090000-a1b2`, startedAt: `2026-12-0${n}T09:00:00.000Z`, pages: lcps.map((lcpMs, i) => page(`/p${i}`, 375, { lcpMs })), pageCount: lcps.length, ...over });

  it('the median of an even count is the mean of the middle two; an empty list has none', () => {
    expect([medianOf([3, 1, 2]), medianOf([4, 1, 3, 2]), medianOf([])]).toEqual([2, 2.5, null]);
  });

  it('the history is oldest first and ends with the current run, with fixCounts, pages and the median LCP', () => {
    const a = at(1, [1000, 3000], { must: 2, should: 1, verdict: 'FAIL' });
    const b = at(2, [1000]);
    const now = at(3, [500, 700, 900]);
    const { points, cut } = historyOf(now, [b, a]);
    expect(cut).toBe(false);
    expect(points.map((p) => [p.ref, p.current, p.verdict, p.must, p.should, p.medianLcpMs, p.pages])).toEqual([
      [a.ref, false, 'FAIL', 2, 1, 2000, 2],
      [b.ref, false, 'PASS', 0, 0, 1000, 1],
      [now.ref, true, 'PASS', 0, 0, 700, 3],
    ]);
  });

  it('keeps the newest 20 and says it cut', () => {
    const earlier = Array.from({ length: 25 }, (_, i) => run({ runId: `202611${String(25 - i).padStart(2, '0')}-090000-a1b2`, ref: `r${25 - i}` }));
    const { points, cut } = historyOf(run({ ref: 'now' }), earlier);
    expect(points).toHaveLength(HISTORY_MAX);
    expect([cut, points.at(-1)?.ref, points[0]?.ref]).toEqual([true, 'now', 'r7']);
  });

  const chain = (lcps: Array<number | null>): ReturnType<typeof at>[] =>
    lcps.map((l, i) => at(i + 1, [], { pages: l === null ? [] : [page('/p0', 375, { lcpMs: l })] }));

  it.each([
    ['2 earlier samples is not enough for a trend', [1000, 1000, 5000], null],
    ['3 earlier samples and this run over both limits: slower', [1000, 1100, 900, 5000], 'slower'],
    ['3 earlier samples and this run far under: faster', [3000, 3100, 2900, 1000], 'faster'],
    ['3 earlier samples and this run inside the limits: steady (and listed only as one of the slowest)', [1000, 1100, 900, 1050], 'steady'],
  ])('%s', (_name, lcps, state) => {
    const runs = chain(lcps);
    const now = runs.at(-1);
    if (now === undefined) throw new Error('no run');
    const { trends, total } = trendsOf(now, runs);
    if (state === null) {
      expect([trends, total]).toEqual([[], 0]);
      return;
    }
    expect(trends).toHaveLength(1);
    expect(trends[0]).toMatchObject({ route: '/p0', path: '/p0', viewport: 375, metric: 'lcp', state, current: lcps.at(-1) });
    expect(trends[0]?.values).toEqual(lcps);
    expect(trends[0]?.median).toBe(medianOf(lcps.slice(0, -1)));
  });

  it('a run with no value for the page is a null in the line and not a sample', () => {
    const runs = chain([1000, null, 1000, 1000, 1000, 5000]);
    const trend = trendsOf(runs.at(-1) as (typeof runs)[number], runs).trends[0];
    expect(trend?.values).toEqual([1000, null, 1000, 1000, 1000, 5000]);
    expect(trend?.state).toBe('slower');
    expect(trendsOf(runs.at(-1) as (typeof runs)[number], chain([1000, null, null, null, 1000, 5000])).total).toBe(0);
  });

  it('lists the pages out of line and the 5 slowest, each once, cut at 20 with the total counted', () => {
    const many = Array.from({ length: 30 }, (_, i) => i);
    const earlier = [1, 2, 3].map((n) => at(n, many.map(() => 1000)));
    const now = at(4, many.map((i) => (i < 25 ? 5000 : 1000 + i)));
    const { trends, total } = trendsOf(now, [...earlier, now]);
    expect(total).toBe(25);
    expect(trends).toHaveLength(TRENDS_MAX);
    expect(trends.every((t) => t.state === 'slower')).toBe(true);
    const slowestOnly = trendsOf(at(4, many.map(() => 1100)), [...earlier, at(4, many.map(() => 1100))]);
    expect([slowestOnly.total, slowestOnly.trends.every((t) => t.state === 'steady')]).toEqual([5, true]);
  });
});

describe('notes, settings and what was not checked', () => {
  const tool = (v: string) => run({ toolVersion: v });

  it.each([
    ['0.4.0', '0.4.3', false],
    ['0.3.2', '0.4.0', true],
    ['0.4.0', '1.0.0', true],
    ['0.4.0', '0.4.0', false],
    ['0.4.0-rc.1', '0.4.0', false],
  ])('the tool changed between %s and %s: %s', (a, b, changed) => {
    expect(toolChanged(a, b)).toBe(changed);
    expect(notesOf(tool(a), tool(b)).includes('tool-version')).toBe(changed);
  });

  it('names each way two runs differ, once, and nothing when they do not', () => {
    const same = run();
    expect(notesOf(same, run())).toEqual([]);
    expect(notesOf(run({ baseURL: 'http://x' }), same)).toEqual(['base-url']);
    expect(notesOf(run({ command: 'run' }), same)).toEqual(['command']);
    expect(notesOf(run({ verdict: 'INCOMPLETE' }), same)).toEqual(['incomplete']);
    expect(notesOf(same, run({ verdict: 'INCOMPLETE' }))).toEqual(['incomplete']);
    expect(notesOf(run({ crawlAuth: 'cookie' }), same)).toEqual(['auth']);
    expect(notesOf(run({ httpAccess: true }), same)).toEqual(['http-access']);
    expect(notesOf(run({ devServer: true }), same)).toEqual(['dev-server']);
    expect(notesOf(run({ widths: [375, 1440] }), same)).toEqual(['viewports']);
    expect(notesOf(run({ recorded: false }), same)).toEqual(['no-record']);
    expect(notesOf(same, run({ recorded: false }))).toEqual(['no-record']);
  });

  it('settings that differ, by key, with a missing one written (not set); none when a run stored no config', () => {
    const a = run({ settings: new Map([['perf.slowApiMs', '500'], ['same', '1'], ['only-then', 'x']]) });
    const b = run({ settings: new Map([['perf.slowApiMs', '800'], ['same', '1'], ['only-now', 'y']]) });
    expect(configRows(a, b)).toEqual({
      total: 3,
      rows: [
        { key: 'only-now', now: 'y', then: '(not set)' },
        { key: 'only-then', now: '(not set)', then: 'x' },
        { key: 'perf.slowApiMs', now: '800', then: '500' },
      ],
    });
    expect(configRows(a, run())).toBeNull();
    expect(configRows(run(), b)).toBeNull();
    expect(configRows(a, a)).toEqual({ rows: [], total: 0 });
  });

  it('cuts the settings at 30 rows and counts them all', () => {
    const keys = Array.from({ length: 40 }, (_, i) => `k${String(i).padStart(2, '0')}`);
    const config = configRows(run({ settings: new Map(keys.map((k) => [k, 'a'])) }), run({ settings: new Map(keys.map((k) => [k, 'b'])) }));
    expect([config?.total, config?.rows.length]).toEqual([40, COMPARE_CONFIG_MAX]);
  });

  it('counts what this run did not load or run: pages, widths, flows and checks of the earlier run, and the problems that went with them', () => {
    const then = run({ routes: ['/a', '/b', '/c'], widths: [375, 1440], flows: [flow('/a', 375)], findings: [finding({ route: '/b' })] });
    const now = run({ routes: ['/a', '/c'], widths: [375], checks: ['console'], flows: [] });
    const comparison = compareRuns(then, now);
    // finding M7: /a and /c lost one screen size, 1440, and it is counted once
    expect(notCheckedOf(then, now, comparison)).toEqual({ problems: 1, pages: 1, widths: 1, checks: 8, flows: 1, rules: 0, cut: 0 });
  });

  it('finding F9e: counts the rules that are off in this run and were on in the earlier one, and not the others', () => {
    const [then, now] = [run({ rulesOff: ['large-js', 'unused-js'] }), run({ rulesOff: ['large-js', 'slow-load', 'heavy-page', 'oversized-image'] })];
    expect(notCheckedOf(then, now, compareRuns(then, now))).toMatchObject({ rules: 3 });
    expect(notCheckedOf(now, then, compareRuns(now, then))).toMatchObject({ rules: 1 });
    expect(notCheckedOf(then, then, compareRuns(then, then))).toMatchObject({ rules: 0 });
  });

  it('finding F9e: counts the routes on which a list was cut in either run, each once, and the routes of a finding whose nodes were dropped', () => {
    const cutAt = (route: string, capped: string[]) => page(route, 375, { capped });
    const then = run({ pages: [cutAt('/a', ['a11y']), cutAt('/b', []), cutAt('/c', [])] });
    const now = run({ pages: [cutAt('/a', ['a11y']), cutAt('/b', ['perf']), cutAt('/c', [])] });
    expect(notCheckedOf(then, now, compareRuns(then, now))).toMatchObject({ cut: 2 });
    expect(notCheckedOf(then, then, compareRuns(then, then))).toMatchObject({ cut: 1 });
    const dropped = run({ pages: [cutAt('/a', []), cutAt('/d', [])], findings: [finding({ route: '/d', omitted: true })] });
    expect(notCheckedOf(dropped, dropped, compareRuns(dropped, dropped))).toMatchObject({ cut: 1 });
    const longList = run({ pages: [cutAt('/a', []), cutAt('/e', [])], findings: [finding({ route: '/e', pathsCut: true })] });
    expect(notCheckedOf(longList, longList, compareRuns(longList, longList))).toMatchObject({ cut: 1 });
    expect(notCheckedOf(run(), run(), compareRuns(run(), run()))).toMatchObject({ cut: 0 });
  });

  it('finding M7: 20 pages of 3 screen sizes against 2 now lose 1 screen size, not 20; one flow at 3 widths is 1 flow, not 3', () => {
    const routes = Array.from({ length: 20 }, (_, i) => `/p${i}`);
    const then = run({ routes, widths: [375, 768, 1440], flows: [375, 768, 1440].map((w) => flow('/p0', w)) });
    const now = run({ routes, widths: [375, 1440], flows: [] });
    expect(notCheckedOf(then, now, compareRuns(then, now))).toMatchObject({ pages: 0, widths: 1, flows: 1 });
  });

  it('finding H3: a flow of the earlier run that this run did not get as far in is counted, and one that got as far is not', () => {
    const then = run({ flows: [flow('/a', 375, { flowId: 'pay', finished: false, reached: 2 }), flow('/a', 375, { flowId: 'search' }), flow('/a', 375, { flowId: 'skipped', finished: false })] });
    const now = run({ flows: [flow('/a', 375, { flowId: 'pay', finished: false, reached: 1 }), flow('/a', 375, { flowId: 'search' })] });
    expect(notCheckedOf(then, now, compareRuns(then, now)).flows).toBe(1);
  });

  it('a skipped page of this run is a page it did not load', () => {
    const then = run({ routes: ['/a', '/b'] });
    const now = run({ pages: [page('/a', 375), page('/b', 375, { skipped: true })] });
    expect(notCheckedOf(then, now, compareRuns(then, now)).pages).toBe(1);
  });
});

describe('problems as rows', () => {
  const problem = (groupKey: string, members: Parameters<typeof finding>[0][], level: Problem['level'] = 'should'): Problem => ({ groupKey, findings: members.map(finding), level });

  it('one row for a problem: the first route, how many more, the widths of all, the source and a message', () => {
    const rows = problemRows([problem('g', [{ route: '/b', viewports: [1440] }, { route: '/a', viewports: [375] }, { route: '/a', viewports: [375, 768] }])], true);
    expect(rows.total).toBe(1);
    expect(rows.rows[0]).toMatchObject({ groupKey: 'g', source: 'console', level: 'should', route: '/a', routes: 2, moreRoutes: 1, viewports: [375, 768, 1440], message: 'console on /a' });
  });

  it('a problem on one route has no moreRoutes; the id of the finding is given for a run that is on the page and not for an earlier one', () => {
    const one = problem('g', [{ route: '/a', id: 'abc123' }]);
    expect(problemRows([one], true).rows[0]).toMatchObject({ id: 'abc123', routes: 1 });
    expect('moreRoutes' in (problemRows([one], true).rows[0] ?? {})).toBe(false);
    expect('id' in (problemRows([one], false).rows[0] ?? {})).toBe(false);
  });

  it('sorts by level (must, should, look, ignored), then source, route and key; cuts at 20 and counts all', () => {
    const levels = ['ignored', 'look', 'should', 'must'] as const;
    const rows = problemRows(levels.map((level, i) => problem(`g${i}`, [{ source: 'z' }], level)), true).rows;
    expect(rows.map((r) => r.level)).toEqual(['must', 'should', 'look', 'ignored']);
    const many = Array.from({ length: 30 }, (_, i) => problem(`g${String(i).padStart(2, '0')}`, [{}]));
    const list = problemRows(many, true);
    expect([list.total, list.rows.length, list.rows[0]?.groupKey]).toEqual([30, COMPARE_LIST_MAX, 'g00']);
  });

  it('a problem with a finding that fails the run shows that finding: its message, its id and its route, not the first by route', () => {
    const rows = problemRows([problem('g', [{ id: 'a-warn', route: '/a', message: 'warning on /a' }, { id: 'b-fail', route: '/b', gating: true, message: 'failure on /b' }], 'must')], true);
    expect(rows.rows[0]).toMatchObject({ id: 'b-fail', message: 'failure on /b', route: '/b', routes: 2, moreRoutes: 1, level: 'must' });
  });

  it('with no finding that fails the run, the finding of the worst severity is shown, then the first by route', () => {
    const [low, high] = [{ id: 'a-low', route: '/a', severity: 'low', message: 'low on /a' }, { id: 'b-high', route: '/b', severity: 'high', message: 'high on /b' }] as const;
    expect(problemRows([problem('g', [low, high])], true).rows[0]).toMatchObject({ id: 'b-high', route: '/b' });
    const [first, second] = [{ id: 'a-1', route: '/a' }, { id: 'b-1', route: '/b' }];
    expect(problemRows([problem('g', [second, first])], true).rows[0]).toMatchObject({ id: 'a-1', route: '/a' });
  });

  it('cuts a message to 200 characters with an ellipsis, and leaves 200 as they are', () => {
    const long = 'x'.repeat(COMPARE_MESSAGE_MAX + 1);
    expect(problemRows([problem('g', [{ message: long }])], true).rows[0]?.message).toBe(`${'x'.repeat(COMPARE_MESSAGE_MAX - 1)}…`);
    expect(problemRows([problem('g', [{ message: 'x'.repeat(COMPARE_MESSAGE_MAX) }])], true).rows[0]?.message).toHaveLength(COMPARE_MESSAGE_MAX);
  });
});
