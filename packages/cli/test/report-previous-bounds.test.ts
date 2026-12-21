import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { redactDeep, type Report } from '@smokejumper/core';
import { readRunPages } from '../src/analyze/read-run';
import type { PageStats } from '../src/analyze/types';
import { scanFor } from '../src/compare/extras';
import { SCAN_FOLDERS } from '../src/compare/scan';
import { previousRunFacts, type RunPlace } from '../src/commands/report-previous';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, pageOf, reportOf, writeRun } from './analyze-fixture';
import { richReport } from './report-fixture';

/**
 * D337 (3) and (4): the earlier run is a folder of input, and what it holds must not decide how much work a render does. The
 * behaviour under test is how many files are opened, so readFile is counted; it still reads (a pass-through, not a stub).
 */
const reads = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const counted = ((...args: Parameters<typeof actual.readFile>) => {
    reads.push(String(args[0]));
    return actual.readFile(...args);
  }) as typeof actual.readFile;
  return { ...actual, readFile: counted };
});

const ORIGIN = 'http://localhost:3000';
const GROUP = 'pr-42';
const EARLIER = '20261216-100000-a1b1';
const CURRENT = '20261218-100000-a1b3';

beforeEach(() => {
  reads.length = 0;
});

const readsOf = (fragment: string): number => reads.filter((file) => file.includes(fragment)).length;

const slugOf = (route: string): string => (route === '/' ? 'index' : route.slice(1).replace(/\//g, '_'));
const runOver = (id: string): Report['run'] => ({ ...richReport().run, id, runName: GROUP, command: 'run' });
const lcp = (ms: number): PageResultMetrics => ({ lcpMs: ms, cls: 0, inpMs: null, ttfbMs: 30 });
type PageResultMetrics = { lcpMs: number | null; cls: number; inpMs: number | null; ttfbMs: number };

async function currentRun(runsDir: string, route: string): Promise<{ place: RunPlace; report: Report; pages: PageStats[] }> {
  const report = reportOf(CURRENT, [pageOf(route, 375, { url: `${ORIGIN}${route}`, metrics: lcp(2100) })], { run: runOver(CURRENT) });
  const dir = await writeRun(runsDir, `${GROUP}/${CURRENT}`, report, { [`requests/${slugOf(route)}@375.json`]: [entry({ url: `${ORIGIN}${route}` })] });
  const pages = (await readRunPages(dir, redactDeep(report))).pages;
  return { place: { runsDir, id: CURRENT, name: GROUP }, report, pages };
}

const newRunsDir = async (): Promise<string> => join(await makeTempDir('sj-previous-bounds-'), 'runs');

describe('previousRunFacts: the request logs of the earlier run it opens', () => {
  it('opens only the logs of pages this run also has, however many pages the earlier run lists', async () => {
    const runsDir = await newRunsDir();
    const others = Array.from({ length: 300 }, (_, i) => `/other${i}`);
    const earlierPages = ['/checkout', ...others].map((route) => pageOf(route, 375, { url: `${ORIGIN}${route}`, metrics: lcp(1500) }));
    await writeRun(runsDir, `${GROUP}/${EARLIER}`, reportOf(EARLIER, earlierPages, { run: runOver(EARLIER) }), Object.fromEntries(['/checkout', ...others].map((route) => [`requests/${slugOf(route)}@375.json`, [entry({ url: `${ORIGIN}${route}` })]])));
    const now = await currentRun(runsDir, '/checkout');
    reads.length = 0;
    const facts = await previousRunFacts(now.place, now.report, now.pages);
    // the page both runs have is compared (control: the log of it was opened, once) and the 300 others are counted, never opened
    expect(facts).toMatchObject({ compared: 1, worseTotal: 1, gonePages: 300, newPages: 0 });
    expect(readsOf(join('requests', 'checkout@375.json'))).toBe(1);
    expect(readsOf(join('requests', 'other'))).toBe(0);
  });

  it('opens a log once when 500 pages of the earlier run all name it', async () => {
    const runsDir = await newRunsDir();
    const same = Array.from({ length: 500 }, () => pageOf('/checkout', 375, { url: `${ORIGIN}/checkout`, metrics: lcp(1500), requestLog: 'requests/x.json' }));
    await writeRun(runsDir, `${GROUP}/${EARLIER}`, reportOf(EARLIER, same, { run: runOver(EARLIER) }), { 'requests/x.json': [entry({ url: `${ORIGIN}/checkout` })] });
    const now = await currentRun(runsDir, '/checkout');
    reads.length = 0;
    const facts = await previousRunFacts(now.place, now.report, now.pages);
    expect(facts).toMatchObject({ compared: 1, worseTotal: 1, gonePages: 0 });
    expect(readsOf(join('requests', 'x.json'))).toBe(1);
  });

  it('opens a log once when the pages of this run are 40 different routes and the earlier run points them all at one log', async () => {
    const runsDir = await newRunsDir();
    const routes = Array.from({ length: 40 }, (_, i) => `/r${i}`);
    const earlierPages = routes.map((route) => pageOf(route, 375, { url: `${ORIGIN}${route}`, metrics: lcp(1500), requestLog: 'requests/x.json' }));
    await writeRun(runsDir, `${GROUP}/${EARLIER}`, reportOf(EARLIER, earlierPages, { run: runOver(EARLIER) }), { 'requests/x.json': [entry()] });
    const report = reportOf(CURRENT, routes.map((route) => pageOf(route, 375, { url: `${ORIGIN}${route}`, metrics: lcp(2100) })), { run: runOver(CURRENT) });
    const dir = await writeRun(runsDir, `${GROUP}/${CURRENT}`, report, Object.fromEntries(routes.map((route) => [`requests/${slugOf(route)}@375.json`, [entry()]])));
    const pages = (await readRunPages(dir, redactDeep(report))).pages;
    reads.length = 0;
    await previousRunFacts({ runsDir, id: CURRENT, name: GROUP }, report, pages);
    expect(readsOf(join('requests', 'x.json'))).toBe(1);
  });
});

describe('readRunPages: which logs it opens', () => {
  const twoPages = [
    pageOf('/a', 375, { requestLog: 'requests/shared.json' }),
    pageOf('/b', 375, { requestLog: 'requests/shared.json' }),
    pageOf('/c', 375),
  ];

  it('opens a log file for one page only and lists the other page that names it as not analyzed', async () => {
    const runsDir = await newRunsDir();
    const report = reportOf(CURRENT, twoPages, { run: runOver(CURRENT) });
    const dir = await writeRun(runsDir, `${GROUP}/${CURRENT}`, report, { 'requests/shared.json': [entry()], 'requests/c@375.json': [entry()] });
    reads.length = 0;
    const read = await readRunPages(dir, report);
    expect(read.pages.map((page) => page.route)).toEqual(['/a', '/c']);
    expect(read.notAnalyzed).toEqual([{ route: '/b', viewport: 375, reason: 'request log already read for another page' }]);
    expect(readsOf(join('requests', 'shared.json'))).toBe(1);
  });

  it('with `only` it looks at the pages of those identities and lists no other page', async () => {
    const runsDir = await newRunsDir();
    const report = reportOf(CURRENT, twoPages, { run: runOver(CURRENT) });
    const dir = await writeRun(runsDir, `${GROUP}/${CURRENT}`, report, { 'requests/shared.json': [entry()], 'requests/c@375.json': [entry()] });
    reads.length = 0;
    const read = await readRunPages(dir, report, { only: new Set([`/c\n/c\n375`]) });
    expect(read.pages.map((page) => page.route)).toEqual(['/c']);
    expect(read.notAnalyzed).toEqual([]);
    expect(readsOf(join('requests', 'shared.json'))).toBe(0);
    expect(readsOf(join('requests', 'c@375.json'))).toBe(1);
  });
});

describe('previousRunFacts: the run folders it opens', () => {
  const specsRoute = '/checkout';

  /** `broken` run folders of the group, newest first right below the current run, whose report.json is not JSON, then a good earlier run below them. */
  async function withBroken(broken: number): Promise<{ place: RunPlace; report: Report; pages: PageStats[]; runsDir: string; brokenDirs: string[] }> {
    const runsDir = await newRunsDir();
    const earlierPages = [pageOf(specsRoute, 375, { url: `${ORIGIN}${specsRoute}`, metrics: lcp(1500) })];
    await writeRun(runsDir, `${GROUP}/${EARLIER}`, reportOf(EARLIER, earlierPages, { run: runOver(EARLIER) }), { 'requests/checkout@375.json': [entry({ url: `${ORIGIN}${specsRoute}` })] });
    const brokenDirs: string[] = [];
    for (let i = 0; i < broken; i++) {
      const id = `20261217-1000${String(i).padStart(2, '0')}-b${String(i).padStart(3, '0').slice(-3)}`;
      const dir = join(runsDir, GROUP, id);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'report.json'), 'this is not json');
      brokenDirs.push(dir);
    }
    const now = await currentRun(runsDir, specsRoute);
    return { ...now, runsDir, brokenDirs };
  }

  // 0.4: the shared scan opens the SCAN_FOLDERS (60) newest folders older than this run, readable or not
  it('stops after SCAN_FOLDERS older run folders even when none of them can be read, and says the earlier run could not be read', async () => {
    const { place, report, pages, brokenDirs } = await withBroken(SCAN_FOLDERS + 10);
    reads.length = 0;
    const facts = await previousRunFacts(place, report, pages);
    // the good run is older than all 70 broken ones, so it is out of reach (control: the next test finds it with fewer broken ones)
    expect(facts).toEqual({ none: 'unreadable' });
    const opened = brokenDirs.filter((dir) => readsOf(join(dir, 'report.json')) > 0).length;
    expect(opened).toBe(SCAN_FOLDERS);
    expect(readsOf('report.json')).toBeLessThanOrEqual(SCAN_FOLDERS);
  });

  it('still finds the earlier run behind a few unreadable ones (control)', async () => {
    const { place, report, pages } = await withBroken(5);
    expect(await previousRunFacts(place, report, pages)).toMatchObject({ ref: `${GROUP}/${EARLIER}`, compared: 1 });
  });

  // 0.4: the scan keeps a digest of each report and drops the report, so the run it compares with is read once for the scan and once more for its request logs
  it('reads the report.json of the run it compares with twice at most: for the scan and for its request logs', async () => {
    const { place, report, pages, runsDir } = await withBroken(0);
    reads.length = 0;
    expect(await previousRunFacts(place, report, pages)).toMatchObject({ ref: `${GROUP}/${EARLIER}`, compared: 1 });
    expect(readsOf(join(runsDir, GROUP, EARLIER, 'report.json'))).toBe(2);
  });

  it('reads it once when the caller gives the scan it already made', async () => {
    const { place, report, pages, runsDir } = await withBroken(0);
    const scan = await scanFor(place, report);
    reads.length = 0;
    expect(await previousRunFacts(place, report, pages, scan)).toMatchObject({ ref: `${GROUP}/${EARLIER}`, compared: 1 });
    expect(readsOf(join(runsDir, GROUP, EARLIER, 'report.json'))).toBe(1);
  });
});
