import { fc, it } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import { chartData, PAIRS_MAX, type ChartData, type ChartPair } from '../src/html/chart-data';
import { HISTORY_MAX, TRENDS_MAX, type ComparePage, type ComparedRun, type HistoryPoint } from '../src/html/extras';
import { calmRun, compareOf, HOSTILE, historyOf, pageRow, runId, trend } from './compare-fixture';

const WIDTHS = [375, 1440];
const list = (rows: ComparePage[]): { rows: ComparePage[]; total: number } => ({ rows, total: rows.length });
const MB = 1024 * 1024;

/** A page whose LCP went from `then` to `now` ms; the transfer did not change. */
const timed = (i: number, then: number, now: number): ComparePage =>
  pageRow(i, { before: { lcpMs: then, transferBytes: MB }, now: { lcpMs: now, transferBytes: MB }, changed: ['lcp'] });

const point = (day: number, over: Partial<HistoryPoint> = {}): HistoryPoint => ({
  ref: runId(day), startedAt: `2026-12-${String(day).padStart(2, '0')}T09:05:00.000Z`, verdict: 'PASS', must: 1, should: 2, medianLcpMs: 2000, pages: 3, current: false, ...over,
});

const data = (runs: ComparedRun[], over: Parameters<typeof compareOf>[1] = {}): ChartData => {
  const made = chartData(compareOf(runs, over), WIDTHS);
  if (made === null) throw new Error('control: expected chart data');
  return made;
};
const timeOf = (run: ComparedRun): ChartPair[] => data([run]).pairs[0]!.time;

describe('the runs the charts draw over time', () => {
  it('are oldest first whatever the order of the data, with this run and a run that did not finish said in words', () => {
    const history = [point(3, { current: true }), point(1), point(2, { verdict: 'INCOMPLETE' })];
    expect(data([calmRun(2)], { history }).runs.map((r) => r.tick)).toEqual(['1 Dec 09:05', '2 Dec 09:05, did not finish', '3 Dec 09:05, this run']);
  });

  it('says both of this run when it did not finish', () => {
    const history = [point(1), point(2, { current: true, verdict: 'INCOMPLETE' })];
    expect(data([calmRun(1)], { history }).runs.at(-1)!.tick).toBe('2 Dec 09:05, this run, did not finish');
  });

  it('carry the counts and the median load time in seconds, with a null and not a zero for a run that has none', () => {
    const history = [point(1, { must: 4, should: 7, medianLcpMs: null }), point(2, { medianLcpMs: 2345 })];
    const [first, second] = data([calmRun(1)], { history }).runs;
    expect([first!.must, first!.should, first!.lcp, first!.lcpText]).toEqual([4, 7, null, 'not measured']);
    expect([second!.lcp, second!.lcpText]).toEqual([2.345, '2.3 s']);
  });

  it('are at most 20: the oldest are left out', () => {
    const history = historyOf(HISTORY_MAX + 4);
    const runs = data([calmRun(1)], { history }).runs;
    expect(runs).toHaveLength(HISTORY_MAX);
    expect(runs.at(-1)!.tick).toContain('this run'); // the newest is kept
  });

  it('turns a count or a time that is not a sensible number into nothing, not into a broken chart', () => {
    const history = [point(1, { must: Number.NaN, should: -3, medianLcpMs: Number.POSITIVE_INFINITY }), point(2)];
    const [first] = data([calmRun(1)], { history }).runs;
    expect([first!.must, first!.should, first!.lcp]).toEqual([0, 0, null]);
  });

  it('are none when the history holds this run alone', () => {
    expect(data([calmRun(1, { slower: list([timed(1, 1000, 3000)]) })], { history: historyOf(1) }).runs).toEqual([]);
  });
});

describe('before and now, the pages that changed most', () => {
  it('orders the pages of both lists by how far they moved, and says slower or faster in a word', () => {
    const run = calmRun(1, { slower: list([timed(1, 1000, 1500), timed(2, 1000, 4000)]), faster: list([timed(3, 3000, 1000)]) });
    expect(timeOf(run).map((p) => [p.name, p.change, p.by, p.beforeText, p.nowText])).toEqual([
      ['/shop/route-2', 'slower', '3.0 s', '1.0 s', '4.0 s'],
      ['/shop/route-3', 'faster', '2.0 s', '3.0 s', '1.0 s'],
      ['/shop/route-1', 'slower', '500 ms', '1.0 s', '1.5 s'],
    ]);
  });

  it('gives the values in seconds and in MB of 1,024 KB', () => {
    const page = pageRow(1, { before: { lcpMs: 1500, transferBytes: MB }, now: { lcpMs: 3100, transferBytes: 3 * MB }, changed: ['lcp', 'transfer'] });
    const pairs = data([calmRun(1, { slower: list([page]) })]).pairs[0]!;
    expect([pairs.time[0]!.before, pairs.time[0]!.now]).toEqual([1.5, 3.1]);
    expect([pairs.size[0]!.before, pairs.size[0]!.now, pairs.size[0]!.change, pairs.size[0]!.by]).toEqual([1, 3, 'larger', '2.0 MB']);
  });

  it('draws a measure only for a page whose measure changed, and never one that is missing on either side', () => {
    const run = calmRun(1, {
      slower: list([
        pageRow(1, { changed: ['transfer'] }),
        pageRow(2, { changed: ['lcp'], before: { lcpMs: null, transferBytes: null }, now: { lcpMs: 4000, transferBytes: null } }),
        pageRow(3, { changed: ['lcp', 'transfer'], before: { lcpMs: 1000, transferBytes: null }, now: { lcpMs: 4000, transferBytes: MB } }),
      ]),
    });
    const pairs = data([run]).pairs[0]!;
    expect(pairs.time.map((p) => p.name)).toEqual(['/shop/route-3']);
    expect(pairs.size.map((p) => p.name)).toEqual(['/shop/route-1']);
  });

  it(`shows at most ${PAIRS_MAX} pages, the ones that moved most`, () => {
    const rows = Array.from({ length: 14 }, (_, i) => timed(i, 1000, 2000 + i * 100));
    const shown = timeOf(calmRun(1, { slower: list(rows) }));
    expect(shown).toHaveLength(PAIRS_MAX);
    expect(shown[0]!.name).toBe('/shop/route-13');
    expect(shown.at(-1)!.name).toBe('/shop/route-4');
  });

  it('lists a page of the same width once', () => {
    expect(timeOf(calmRun(1, { slower: list([timed(1, 1000, 3000), timed(1, 1000, 3000)]) }))).toHaveLength(1);
  });

  it('says the screen size in the words the lists use', () => {
    expect(timeOf(calmRun(1, { slower: list([timed(1, 1000, 3000)]) }))[0]!.where).toBe('at 375 px');
  });

  it('keeps no size pairs when the transfer was not compared', () => {
    const run = calmRun(1, { transferCompared: false, slower: list([pageRow(1)]) });
    expect(data([run]).pairs[0]).toMatchObject({ sizeCompared: false, size: [] });
  });

  it('holds one set of pairs for each comparison of the picker, in its order', () => {
    const runs = [calmRun(2, { slower: list([timed(1, 1000, 3000)]) }), calmRun(1)];
    expect(data(runs).pairs.map((p) => p.time.length)).toEqual([1, 0]);
  });
});

describe('one page over the runs', () => {
  const history = [point(1), point(2), point(3), point(4), point(5, { current: true })];

  it('lines the values up with the runs from the newest, with a null and a word where a run has none', () => {
    const [t] = data([calmRun(1)], { history, trends: [trend(1, { values: [1500, null, 1500, 3100], median: 1500, current: 3100 })] }).trends;
    expect(t!.values).toEqual([null, 1.5, null, 1.5, 3.1]);
    expect(t!.texts).toEqual(['not measured', '1.5 s', 'not measured', '1.5 s', '3.1 s']);
    expect([t!.median, t!.medianText, t!.metric, t!.name]).toEqual([1.5, '1.5 s', 'lcp', '/shop/route-1 at 375 px']);
  });

  it('drops the values that are older than the runs of the history', () => {
    const [t] = data([calmRun(1)], { history: [point(4), point(5, { current: true })], trends: [trend(1, { values: [900, 800, 1500, 3100] })] }).trends;
    expect(t!.values).toEqual([1.5, 3.1]);
  });

  it.each([
    ['transfer', 3 * MB, 3, '3.0 MB'],
    ['inp', 640, 640, '640 ms'],
    ['cls', 0.31, 0.31, '0.31'],
  ] as const)('writes %s in its own unit', (metric, raw, value, text) => {
    const [t] = data([calmRun(1)], { history, trends: [trend(1, { metric, values: [raw, raw, raw, raw, raw], median: raw, current: raw })] }).trends;
    expect([t!.values.at(-1), t!.texts.at(-1), t!.medianText]).toEqual([value, text, text]);
  });

  it('are at most the number of trends the page lists', () => {
    const trends = Array.from({ length: TRENDS_MAX + 3 }, (_, i) => trend(i));
    expect(data([calmRun(1)], { history, trends }).trends).toHaveLength(TRENDS_MAX);
  });

  it('are none without a history to draw them over', () => {
    expect(data([calmRun(1, { slower: list([timed(1, 1000, 3000)]) })], { history: [], trends: [trend(1)] }).trends).toEqual([]);
  });
});

describe('whatever the comparison holds', () => {
  const measure = fc.option(fc.integer({ min: 0, max: 100_000_000 }), { nil: null });
  const side = fc.record({ lcpMs: measure, transferBytes: measure });
  // `size: 'max'`: with the default the lists are too short to ever reach the cap of 10 pages
  const rows = fc.array(fc.record({ id: fc.integer({ min: 0, max: 80 }), before: side, now: side, changed: fc.subarray(['lcp', 'transfer'] as const) }), { maxLength: 80, size: 'max' });

  it.prop([rows])('a chart of before and now never holds more than 10 pages, a page twice, a missing value or a smaller move before a bigger one', (generated) => {
    const made = chartData(compareOf([calmRun(1, { slower: list(generated.map((r) => pageRow(r.id, { before: r.before, now: r.now, changed: [...r.changed] }))) })]), WIDTHS)!;
    for (const [pairs, measureOf] of [[made.pairs[0]!.time, 'lcpMs'], [made.pairs[0]!.size, 'transferBytes']] as const) {
      expect(pairs.length).toBeLessThanOrEqual(PAIRS_MAX);
      expect(new Set(pairs.map((p) => p.name)).size).toBe(pairs.length);
      // every drawn page has a row that really had both values
      for (const pair of pairs) expect(generated.some((r) => `/shop/route-${r.id}` === pair.name && r.before[measureOf] !== null && r.now[measureOf] !== null)).toBe(true);
      const moves = pairs.map((p) => Math.abs(p.now - p.before));
      moves.slice(1).forEach((move, i) => expect(move).toBeLessThanOrEqual(moves[i]! + 0.002)); // the axis values are rounded
    }
  });

  it.prop([fc.integer({ min: 2, max: 25 }), fc.array(measure, { maxLength: 30 })])('the line of a page has one value for each run, and a null is never drawn as a number', (runs, values) => {
    const made = data([calmRun(1)], { history: historyOf(runs), trends: [trend(1, { values })] });
    const line = made.trends[0]!.values;
    expect(line).toHaveLength(made.runs.length);
    // counted from this run backwards: a run with no value, or one older than the values, is a gap
    line.forEach((drawn, i) => expect(drawn === null).toBe((values[values.length - line.length + i] ?? null) === null));
  });
});

describe('when there is something to draw', () => {
  it('says a screen size by the name the run gave it', () => {
    const screens = [{ name: 'phone', width: 375, height: 812 }, { name: 'desk', width: 1920, height: 1080 }];
    const slower = list([pageRow(1)]);
    const made = chartData(compareOf([calmRun(1, { slower })]), [375, 1920], screens)!;
    expect(made.pairs[0]!.time[0]!.where).toBe('on phone');
  });

  it('is nothing for a page with no comparison, or with a comparison that holds nothing to draw', () => {
    expect(chartData(undefined, WIDTHS)).toBeNull();
    expect(chartData(compareOf([], { history: [] }), WIDTHS)).toBeNull();
    expect(chartData(compareOf([calmRun(1)], { history: historyOf(1) }), WIDTHS)).toBeNull();
  });

  it('is the history alone when no earlier run can be compared with', () => {
    expect(chartData(compareOf([], { history: historyOf(3) }), WIDTHS)!.runs).toHaveLength(3);
  });

  it('keeps a hostile path as the text it is: the chart writes it on a canvas, never as markup', () => {
    const run = calmRun(1, { slower: list([pageRow(1, { path: HOSTILE })]) });
    expect(timeOf(run)[0]!.name).toBe(HOSTILE);
  });

  it('cuts a very long path, so that a hand-edited report cannot make the data large', () => {
    const run = calmRun(1, { slower: list([pageRow(1, { path: `/${'a'.repeat(5000)}` })]) });
    expect(timeOf(run)[0]!.name.length).toBeLessThanOrEqual(200);
    expect(timeOf(run)[0]!.name.endsWith('…')).toBe(true);
  });
});
