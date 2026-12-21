import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { COMPARE_RUNS_MAX } from '@smokejumper/report';
import { readRunPages } from '../src/analyze/read-run';
import { buildCompareExtras, scanFor } from '../src/compare/extras';
import type { EarlierRun } from '../src/compare/scan';
import { recordOf } from '../src/compare/record';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, pageOf, reportOf, writeRun } from './analyze-fixture';
import { richReport } from './report-fixture';

const GROUP = 'pr-42';
const id = (day: number): string => `202612${String(day).padStart(2, '0')}-100000-a1b2`;
const KB = 1024;

function overflow(n: number, over: Partial<Finding> = {}): Finding {
  const key = `${n}`.padEnd(64, 'a');
  return {
    id: `f${String(n).padStart(11, '0')}`,
    fingerprint: key,
    groupKey: `g${n}`.padEnd(64, 'b'),
    source: 'overflow',
    severity: 'high',
    status: 'new',
    gating: true,
    route: '/a',
    url: 'http://localhost:3000/a',
    viewports: [375],
    message: 'Text is clipped horizontally',
    evidence: {},
    ...over,
  };
}

interface Day {
  day: number;
  findings?: Finding[];
  pages?: PageResult[];
  logs?: Record<string, unknown>;
  over?: Partial<Report>;
}

function reportOn({ day, findings = [], pages = [pageOf('/a', 375)], over = {} }: Day): Report {
  const base = richReport();
  const verdict = findings.some((f) => f.gating) ? 1 : 0;
  return reportOf(id(day), pages, {
    run: { ...base.run, id: id(day), runName: GROUP, command: 'run', baseURL: 'http://localhost:3000' },
    findings,
    summary: { ...base.summary, exitCode: verdict, pages: pages.length },
    ...over,
  });
}

async function world(days: Day[], now: Day) {
  const runsDir = join(await makeTempDir('sj-extras-'), 'runs');
  const dirs = new Map<number, string>();
  for (const d of [...days, now]) dirs.set(d.day, await writeRun(runsDir, `${GROUP}/${id(d.day)}`, reportOn(d), d.logs ?? { 'requests/a@375.json': [entry()] }));
  const report = reportOn(now);
  const place = { runsDir, id: id(now.day), name: GROUP };
  const scan = await scanFor(place, report);
  const stats = (await readRunPages(dirs.get(now.day) as string, report)).pages;
  return { runsDir, report, place, scan, stats, dirs };
}

describe('buildCompareExtras: one comparison per earlier run, the default pick first', () => {
  it('the problem of the earlier run that is gone is fixed, the new one is new, the one in both is still there', async () => {
    const w = await world(
      [{ day: 3, findings: [overflow(1), overflow(2)] }],
      { day: 9, findings: [overflow(2), overflow(3, { route: '/a', viewports: [375] })] },
    );
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null });
    const [first] = extras.runs;
    expect(extras.selected).toBe(`${GROUP}/${id(3)}`);
    expect(first).toMatchObject({ ref: `${GROUP}/${id(3)}`, how: 'group', command: 'run', verdict: 'FAIL', still: 1, unseen: 0, notCompared: 0 });
    expect(first?.fresh.rows.map((r) => r.groupKey)).toEqual([`g3`.padEnd(64, 'b')]);
    expect(first?.fixed.rows.map((r) => r.groupKey)).toEqual([`g1`.padEnd(64, 'b')]);
    expect([first?.fresh.total, first?.fixed.total]).toEqual([1, 1]);
    expect(first?.fixed.rows[0]).not.toHaveProperty('id');
    expect(first?.fresh.rows[0]).toHaveProperty('id');
  });

  it('a problem that this run did not look for is not fixed: the page was not loaded', async () => {
    const w = await world([{ day: 3, findings: [overflow(1)] }], { day: 9, pages: [pageOf('/other', 375)] });
    const [first] = (await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null })).runs;
    expect(first?.fixed.total).toBe(0);
    expect(first?.notChecked).toMatchObject({ problems: 1, pages: 1 });
  });

  it('a run with no measured page still compares its findings (it is not behind the no-pages gate)', async () => {
    const w = await world([{ day: 3, findings: [overflow(1)] }], { day: 9, pages: [], findings: [overflow(2)] });
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null });
    expect(extras.runs).toHaveLength(1);
    expect(extras.runs[0]?.fresh.total + (extras.runs[0]?.unseen ?? 0)).toBeGreaterThan(0);
  });

  it('no earlier run: none, no runs, no history', async () => {
    const w = await world([], { day: 9 });
    expect(await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null })).toEqual({
      runs: [],
      selected: null,
      none: 'no-earlier-run',
      history: [],
      historyCut: false,
      trends: [],
      trendsTotal: 0,
    });
  });

  it('a run folder outside the runs layout has nothing to scan: outside-runs-dir', async () => {
    const w = await world([{ day: 3 }], { day: 9 });
    const extras = await buildCompareExtras({ report: w.report, place: { ...w.place, id: null }, stats: w.stats, scan: { runs: [], how: null, warnings: [], cut: false }, chosen: null });
    expect([extras.none, extras.runs]).toEqual(['outside-runs-dir', []]);
  });

  it('an earlier run in the group whose report.json cannot be read is unreadable, not "no earlier run"', async () => {
    const w = await world([], { day: 9 });
    const warned = [`${GROUP}/${id(3)}: report.json could not be read`];
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: { ...w.scan, warnings: warned }, chosen: null });
    expect(extras.none).toBe('unreadable');
  });

  it('lists at most 10 runs, newest first, and keeps the history and trend of all of them', async () => {
    const days = Array.from({ length: 14 }, (_, i) => ({ day: i + 1 }));
    const w = await world(days, { day: 20 });
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null });
    expect(extras.runs).toHaveLength(COMPARE_RUNS_MAX);
    expect(extras.runs.map((r) => r.ref)[0]).toBe(`${GROUP}/${id(14)}`);
    expect(extras.history).toHaveLength(15);
    expect(extras.history.at(-1)).toMatchObject({ ref: `${GROUP}/${id(20)}`, current: true });
    expect(extras.history[0]?.ref).toBe(`${GROUP}/${id(1)}`);
  });

  it('a chosen run is selected and comes with how: chosen; a chosen run past the list is added to it', async () => {
    const days = Array.from({ length: 12 }, (_, i) => ({ day: i + 1 }));
    const w = await world(days, { day: 20 });
    const inList = w.scan.runs.find((r) => r.rec.ref === `${GROUP}/${id(5)}`) as EarlierRun;
    const named = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: inList });
    expect(named.selected).toBe(`${GROUP}/${id(5)}`);
    expect(named.runs.find((r) => r.ref === `${GROUP}/${id(5)}`)?.how).toBe('chosen');
    expect(named.runs.filter((r) => r.how === 'chosen')).toHaveLength(1);
    const outside = w.scan.runs.find((r) => r.rec.ref === `${GROUP}/${id(1)}`) as EarlierRun;
    const added = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: outside });
    expect([added.runs.length, added.runs.at(-1)?.ref, added.selected]).toEqual([COMPARE_RUNS_MAX + 1, `${GROUP}/${id(1)}`, `${GROUP}/${id(1)}`]);
  });

  it('transfer is compared for the default pick, and for no other run, which have no logs read', async () => {
    const heavy = { 'requests/a@375.json': [entry({ transferBytes: 600 * KB })] };
    const light = { 'requests/a@375.json': [entry({ transferBytes: 100 * KB })] };
    const w = await world([{ day: 2, logs: light }, { day: 3, logs: light }], { day: 9, logs: heavy });
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null });
    const [newest, older] = extras.runs;
    expect([newest?.transferCompared, older?.transferCompared]).toEqual([true, false]);
    expect(newest?.slower.rows.map((r) => [r.path, r.changed])).toEqual([['/a', ['transfer']]]);
    expect(older?.slower.total).toBe(0);
  });

  it('LCP is compared for every run from report.json alone', async () => {
    const slow = pageOf('/a', 375, { metrics: { lcpMs: 3000, cls: 0, inpMs: null, ttfbMs: 30 } });
    const w = await world([{ day: 2 }, { day: 3 }], { day: 9, pages: [slow] });
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null });
    expect(extras.runs.map((r) => r.slower.total)).toEqual([1, 1]);
    expect(extras.runs.map((r) => r.transferCompared)).toEqual([true, false]);
  });

  it('the trend of a page over the history: 3 earlier samples and this run far over them', async () => {
    const slow = pageOf('/a', 375, { metrics: { lcpMs: 4000, cls: 0, inpMs: null, ttfbMs: 30 } });
    const w = await world([{ day: 1 }, { day: 2 }, { day: 3 }], { day: 9, pages: [slow] });
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null });
    expect(extras.trends).toMatchObject([{ route: '/a', metric: 'lcp', state: 'slower', median: 900, current: 4000, values: [900, 900, 900, 4000] }]);
    expect(extras.trendsTotal).toBe(1);
  });

  it('what a finding of an earlier run says is redacted in the result', async () => {
    const leaky = overflow(1, { message: 'failed https://user:hunter2@host.test/x?token=abc123def456ghi' });
    const w = await world([{ day: 3, findings: [leaky] }], { day: 9 });
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null });
    const text = JSON.stringify(extras);
    expect(extras.runs[0]?.fixed.rows[0]?.message).toContain('failed');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('abc123def456ghi');
  });

  it('this run, recorded as a digest, is what the rule reads: the same report gives the same comparison', async () => {
    const w = await world([{ day: 3, findings: [overflow(1)] }], { day: 9, findings: [overflow(1)] });
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: null });
    expect(extras.runs[0]).toMatchObject({ still: 1 });
    expect(recordOf(w.report).findings).toHaveLength(1);
  });
});
