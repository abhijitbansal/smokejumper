// The anomaly scan a run makes by itself (D406): what goes into `analysisStats` and `analysis/stats.json` for the request logs
// of a run folder. No browser and no model: the run folders are written here. The wiring into a run is `run-scan-wiring.test.ts`.
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Report } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import { readRunReads } from '../src/commands/report-extras';
import { analysisStatsOf, scanRun } from '../src/commands/run-scan';
import type { AnalysisStats } from '../src/analyze/types';
import { runCli } from '../src/program';
import { entry, pageOf, reportOf, twoRuns, writeRun } from './analyze-fixture';
import { analyze, NEWER_REF, OLDER_REF, statsOf } from './analyze-shared';
import { fakeIo } from './fake-io';

const NOW = new Date('2026-12-21T10:00:00.000Z');
const ORIGIN = 'http://localhost:3000';
const ID = '20261221-100000-a1b2';
/** the reason as the page says it: no flag of a command in it */
const NO_EARLIER = 'no earlier run to compare with';

const reportOnDisk = async (dir: string): Promise<Report> => JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report;

/** `scanRun` of the run in `dir` as a finished run makes it: the report it was written from, read once. */
async function scan(dir: string, runsDir: string, ref: string, report?: Report) {
  const from = report ?? (await reportOnDisk(dir));
  const [name, id] = ref.includes('/') ? (ref.split('/') as [string, string]) : [null, ref];
  const place = { runsDir, id, name };
  const warnings: string[] = [];
  const scanned = await scanRun(from, { runDir: dir, place, ref, reads: await readRunReads(dir, from, place), warn: (text) => warnings.push(text) });
  return { report: from, scanned, warnings };
}

/** Five pages at one width; `/e` transfers 500,000 bytes and each of the others 1,024. */
async function fivePages() {
  const runsDir = await makeTempDir('sj-scan-');
  const routes = ['/a', '/b', '/c', '/d', '/e'];
  const logs = Object.fromEntries(routes.map((route) => [`requests${route}@1440.json`, [entry({ url: `${ORIGIN}${route}`, transferBytes: route === '/e' ? 500_000 : 1024 })]]));
  const dir = await writeRun(runsDir, ID, reportOf(ID, routes.map((route) => pageOf(route, 1440))), logs);
  return { runsDir, dir };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('scanRun', () => {
  it('puts what it flagged in the report, with the count and why nothing was compared, when there is no earlier run', async () => {
    const { runsDir, dir } = await fivePages();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);

    const { report, scanned, warnings } = await scan(dir, runsDir, ID);

    expect(scanned.analysisStats).toEqual({
      computedAt: NOW.toISOString(),
      passes: 5,
      flags: 1,
      items: [{ id: 'F1', kind: 'outlier-transfer', route: '/e', viewport: 1440, message: 'It transfers 488.3 KB. A typical page of this run transfers 1.0 KB.' }],
      compareNote: NO_EARLIER,
    });
    const { analysisStats: _added, ...rest } = scanned;
    expect(rest).toEqual(report);
    expect((await statsOf(dir)).flags.map((f) => f.kind)).toEqual(['outlier-transfer']);
    expect(warnings).toEqual([]);
  });

  it('keeps ten failed and ten cancelled requests of a page in stats.json, with the whole counts, though the report page lists more', async () => {
    const runsDir = await makeTempDir('sj-scan-');
    const many = (failure: string, name: string) => Array.from({ length: 12 }, (_, i) => entry({ url: `${ORIGIN}/api/${name}-${i}`, status: undefined, failure }));
    const log = [...many('net::ERR_CONNECTION_REFUSED', 'down'), ...many('net::ERR_ABORTED', 'left')];
    const dir = await writeRun(runsDir, ID, reportOf(ID, [pageOf('/a', 1440)]), { 'requests/a@1440.json': log });

    await scan(dir, runsDir, ID);

    const [page] = (await statsOf(dir)).pages;
    expect({ failed: page?.failed.length, failedCount: page?.failedCount, cancelled: page?.cancelled.length, cancelledCount: page?.cancelledCount }).toEqual({
      failed: 10,
      failedCount: 12,
      cancelled: 10,
      cancelledCount: 12,
    });
  });

  it('compares with the previous run of the group and names it', async () => {
    const { runsDir, newer } = await twoRuns();

    const { scanned } = await scan(newer, runsDir, NEWER_REF);

    expect(scanned.analysisStats).toMatchObject({
      passes: 2,
      flags: 1,
      comparedWith: OLDER_REF,
      items: [{ id: 'F1', kind: 'endpoint-new', route: '/a', viewport: 1440, endpoint: 'GET /api/extra', message: 'GET /api/extra is requested now. The earlier run did not request it.' }],
    });
    expect(scanned.analysisStats).not.toHaveProperty('compareNote');
  });

  it('stores what analyze --print stores for the same folder', async () => {
    const { cwd, runsDir, newer } = await twoRuns();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { scanned } = await scan(newer, runsDir, NEWER_REF);

    expect((await analyze(cwd, ['--print'])).code).toBe(0);

    expect((await reportOnDisk(newer)).analysisStats).toEqual(scanned.analysisStats);
  });

  it('names an earlier page that this run does not have in stats.json', async () => {
    const { runsDir, newer } = await twoRuns();
    const report = reportOf('20261213-101500-a1b2', [pageOf('/a', 1440)]);

    await scan(newer, runsDir, NEWER_REF, report);

    expect((await statsOf(newer)).compare?.onlyInCompare).toEqual(['/b@1440']);
  });

  it('keeps the first 100 items and counts them all', async () => {
    const runsDir = await makeTempDir('sj-scan-');
    // 1 byte each, so that the page's transfer does not grow past the limit that would be a flag of its own
    const calls = Array.from({ length: 120 }, (_, i) => entry({ url: `${ORIGIN}/api/item-${String(i).padStart(3, '0')}`, transferBytes: 1 }));
    const older = '20261213-100000-a1b1';
    await writeRun(runsDir, older, reportOf(older, [pageOf('/a', 1440)]), { 'requests/a@1440.json': [entry()] });
    const dir = await writeRun(runsDir, ID, reportOf(ID, [pageOf('/a', 1440)]), { 'requests/a@1440.json': [entry(), ...calls] });

    const { scanned } = await scan(dir, runsDir, ID);

    expect(scanned.analysisStats?.flags).toBe(120);
    expect(scanned.analysisStats?.items?.map((item) => item.id)).toEqual(Array.from({ length: 100 }, (_, i) => `F${i + 1}`));
  });

  it('masks a secret in every text it puts in the report', () => {
    const planted = ['ghp', 'a'.repeat(36)].join('_');
    // built by hand: in a real run the request log is masked before it is read, which would hide a missing mask here
    const stats = {
      pages: [],
      outliers: [],
      flags: [{ id: 'F1', kind: 'endpoint-new', route: `/r/${planted}`, viewport: 375, page: 'a@375', endpoint: `GET /e/${planted}`, message: `GET /m/${planted} is new` }],
      compare: { run: { id: 'x', ref: `group/${planted}` } },
    } as unknown as AnalysisStats;

    const made = analysisStatsOf(stats, NOW.toISOString());

    expect(JSON.stringify(made)).not.toContain(planted);
    // control: the four texts are there, masked
    expect([made.items?.[0]?.route, made.items?.[0]?.endpoint, made.items?.[0]?.message, made.comparedWith]).toEqual([
      '/r/ghp_…REDACTED', 'GET /e/ghp_…REDACTED', 'GET /m/ghp_…REDACTED is new', 'group/ghp_…REDACTED',
    ]);
  });

  it('keeps the items when compare draws the page again', async () => {
    const { cwd, newer } = await twoRuns();
    expect((await analyze(cwd, ['--print'])).code).toBe(0);
    const before = (await reportOnDisk(newer)).analysisStats;

    const f = fakeIo(cwd);
    expect(await runCli(['compare', NEWER_REF, '--with', OLDER_REF], f.io)).toBe(0);

    expect((await reportOnDisk(newer)).analysisStats).toEqual(before);
    expect(await readFile(join(newer, 'report.html'), 'utf8')).toContain('data-part="scan-item" data-kind="endpoint-new"');
  });

  it('leaves the report as it was and writes nothing when no page pass has a request log', async () => {
    const runsDir = await makeTempDir('sj-scan-');
    const { requestLog: _omitted, ...bare } = pageOf('/a', 1440);
    const dir = await writeRun(runsDir, ID, reportOf(ID, [bare]), {});

    const { report, scanned, warnings } = await scan(dir, runsDir, ID);

    expect(scanned).toEqual(report);
    expect(scanned).not.toHaveProperty('analysisStats');
    await expect(stat(join(dir, 'analysis'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(warnings).toEqual([]);
  });

  it('warns about entries of a log of this run that it could not read (F17)', async () => {
    const runsDir = await makeTempDir('sj-scan-');
    const dir = await writeRun(runsDir, ID, reportOf(ID, [pageOf('/a', 1440)]), { 'requests/a@1440.json': [entry({ url: `${ORIGIN}/a` }), 'not an entry'] });

    const { warnings } = await scan(dir, runsDir, ID);

    expect(warnings).toEqual(['/a at 1440: 1 entries of requests/a@1440.json were not read']);
  });

  it('warns when no log of the run could be read, one line for each page, and ten at most (F17)', async () => {
    const runsDir = await makeTempDir('sj-scan-');
    const routes = Array.from({ length: 12 }, (_, i) => `/p${i}`);
    const logs = Object.fromEntries(routes.map((route) => [`requests${route}@1440.json`, 'not json']));
    const dir = await writeRun(runsDir, ID, reportOf(ID, routes.map((route) => pageOf(route, 1440))), logs);

    const { scanned, warnings } = await scan(dir, runsDir, ID);

    expect(scanned).not.toHaveProperty('analysisStats');
    expect(warnings).toHaveLength(11);
    expect(warnings[0]).toContain('/p0 at 1440');
    expect(warnings[10]).toBe('2 more warnings about the request logs of this run are not shown');
  });

  it('keeps the items in the report and warns when stats.json cannot be written', async () => {
    const { runsDir, dir } = await fivePages();
    await writeFile(join(dir, 'analysis'), 'not a folder');

    const { scanned, warnings } = await scan(dir, runsDir, ID);

    expect(scanned.analysisStats?.flags).toBe(1);
    expect(warnings).toEqual([expect.stringContaining('analysis is not a folder')]);
  });
});
