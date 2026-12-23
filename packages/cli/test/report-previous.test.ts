import { mkdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { redactDeep, type Report } from '@smokejumper/core';
import type { PreviousRun } from '@smokejumper/report';
import { readRunPages } from '../src/analyze/read-run';
import type { PageStats } from '../src/analyze/types';
import { SCAN_FOLDERS } from '../src/compare/scan';
import { PREVIOUS_WORSE_MAX, previousRunFacts, type RunPlace } from '../src/commands/report-previous';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, pageOf, reportOf, writeRun } from './analyze-fixture';
import { richReport } from './report-fixture';

const GROUP = 'pr-42';
const ORIGIN = 'http://localhost:3000';
const TWENTY_MB = 20 * 1024 * 1024;
/** day 16 to 19 of December 2026: ids sort as the times do */
const EARLIER = '20261216-100000-a1b1';
const NEWER_EARLIER = '20261217-100000-a1b2';
const CURRENT = '20261218-100000-a1b3';

interface PageSpec {
  route: string;
  lcp: number | null;
  bytes?: number;
  viewport?: number;
  /** the query of the page's URL, the way a crawl sees it */
  search?: string;
  /** the site refused the page: loaded, not checked, nothing measured */
  refused?: boolean;
}
interface RunOver {
  name?: string | null;
  command?: 'run' | 'crawl';
  baseURL?: string;
}

const slugOf = (route: string): string => (route === '/' ? 'index' : route.slice(1).replace(/\//g, '_'));
const viewportOf = (spec: PageSpec): number => spec.viewport ?? 375;

function reportWith(id: string, specs: readonly PageSpec[], over: RunOver = {}): Report {
  const base = richReport().run;
  const pages = specs.map((spec) =>
    pageOf(spec.route, viewportOf(spec), {
      url: `${ORIGIN}${spec.route}${spec.search ?? ''}`,
      metrics: { lcpMs: spec.lcp, cls: 0, inpMs: null, ttfbMs: 30 },
      ...(spec.refused ? { status: 403, ok: false, incomplete: ['refused'] } : {}),
    }),
  );
  return reportOf(id, pages, {
    run: { ...base, id, runName: over.name ?? null, command: over.command ?? 'run', baseURL: over.baseURL ?? base.baseURL },
  });
}

const logsOf = (specs: readonly PageSpec[]): Record<string, unknown> =>
  Object.fromEntries(specs.map((spec) => [`requests/${slugOf(spec.route)}@${viewportOf(spec)}.json`, [entry({ url: `${ORIGIN}${spec.route}`, transferBytes: spec.bytes ?? 1024 })]]));

/** `<runsDir>/<ref>` as a run of these pages; returns the run directory and its report. */
async function addRun(runsDir: string, ref: string, specs: readonly PageSpec[], over: RunOver = {}): Promise<{ dir: string; report: Report }> {
  const id = ref.split('/').pop() as string;
  const report = reportWith(id, specs, over);
  return { dir: await writeRun(runsDir, ref, report, logsOf(specs)), report };
}

async function pagesOf(dir: string, report: Report): Promise<PageStats[]> {
  return (await readRunPages(dir, redactDeep(report))).pages;
}

/** A runs directory holding the group run `EARLIER` with these pages, and the current run `CURRENT` of the group with those. */
async function twoRuns(earlier: readonly PageSpec[], current: readonly PageSpec[]): Promise<{ runsDir: string; place: RunPlace; report: Report; pages: PageStats[] }> {
  const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
  await addRun(runsDir, `${GROUP}/${EARLIER}`, earlier, { name: GROUP });
  const now = await addRun(runsDir, `${GROUP}/${CURRENT}`, current, { name: GROUP });
  return { runsDir, place: { runsDir, id: CURRENT, name: GROUP }, report: now.report, pages: await pagesOf(now.dir, now.report) };
}

const worseOf = (facts: PreviousRun): Extract<PreviousRun, { ref: string }> => {
  if ('none' in facts) throw new Error(`expected a comparison, got ${facts.none}`);
  return facts;
};

describe('previousRunFacts: which run, and what changed', () => {
  it('picks the newest earlier run of the group and skips a plan pack between them', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    const specs = [{ route: '/checkout', lcp: 1500 }];
    await addRun(runsDir, `${GROUP}/${EARLIER}`, specs, { name: GROUP });
    await addRun(runsDir, `${GROUP}/${NEWER_EARLIER}`, specs, { name: GROUP });
    // a plan pack newer than both runs: it has pages (routes) but is never a run to compare with
    await mkdir(join(runsDir, GROUP, '20261217-150000-a1b9', 'plan'), { recursive: true });
    await writeFile(join(runsDir, GROUP, '20261217-150000-a1b9', 'plan', 'pack.json'), JSON.stringify({ baseURL: 'http://localhost:3100', routes: ['/checkout'] }));
    const now = await addRun(runsDir, `${GROUP}/${CURRENT}`, specs, { name: GROUP });
    const facts = await previousRunFacts({ runsDir, id: CURRENT, name: GROUP }, now.report, await pagesOf(now.dir, now.report));
    expect(facts).toMatchObject({ ref: `${GROUP}/${NEWER_EARLIER}`, how: 'group' });
  });

  it('without a group it is the previous run of the same command and base URL, and says so', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    const specs = [{ route: '/checkout', lcp: 1500 }];
    await addRun(runsDir, EARLIER, specs);
    const now = await addRun(runsDir, CURRENT, specs);
    const facts = await previousRunFacts({ runsDir, id: CURRENT, name: null }, now.report, await pagesOf(now.dir, now.report));
    expect(facts).toMatchObject({ ref: EARLIER, how: 'command-and-base-url', startedAt: '2026-12-06T09:00:00.000Z' });
  });

  it('a page whose LCP went from 1500 ms to 2100 ms is worse', async () => {
    const { place, report, pages } = await twoRuns([{ route: '/checkout', lcp: 1500 }], [{ route: '/checkout', lcp: 2100 }]);
    const facts = await previousRunFacts(place, report, pages);
    expect(facts).toMatchObject({
      compared: 1,
      worseTotal: 1,
      worse: [{ path: '/checkout', viewport: 375, lcpMs: { current: 2100, previous: 1500, delta: 600 }, flags: ['regression-lcp'] }],
    });
  });

  it('a page whose transfer grew past both limits is worse, and says by how much', async () => {
    const { place, report, pages } = await twoRuns([{ route: '/cart', lcp: 900, bytes: 1_000_000 }], [{ route: '/cart', lcp: 900, bytes: 1_400_000 }]);
    const facts = worseOf(await previousRunFacts(place, report, pages));
    expect(facts.worse).toMatchObject([{ path: '/cart', transferBytes: { current: 1_400_000, previous: 1_000_000, delta: 400_000 }, flags: ['regression-transfer'] }]);
  });

  it('a change under the limits is compared and not worse (control)', async () => {
    const { place, report, pages } = await twoRuns([{ route: '/checkout', lcp: 1500 }], [{ route: '/checkout', lcp: 1700 }]);
    const facts = await previousRunFacts(place, report, pages);
    expect(facts).toMatchObject({ compared: 1, worseTotal: 0, worse: [] });
  });

  it.each<[string, boolean, boolean]>([
    ['the site refused in this run', false, true],
    ['the site refused in the earlier run and this one did not ask for', true, false],
  ])('a page that %s is not said to be gone', async (_name, refusedThen, refusedNow) => {
    const home = { route: '/', lcp: 900 };
    const cart = (refused: boolean) => ({ route: '/cart', lcp: null, refused });
    const { place, report, pages } = await twoRuns([home, cart(refusedThen)], refusedNow ? [home, cart(true)] : [home]);
    expect(worseOf(await previousRunFacts(place, report, pages)).gonePages).toBe(0);
  });

  it('25 worse pages give 20 rows, the largest LCP increase first, and worseTotal 25', async () => {
    const routes = Array.from({ length: 25 }, (_, i) => `/p${String(i).padStart(2, '0')}`);
    // page i is 2000 + 100 i ms now and 1000 ms before: every one is over both limits, and a higher i is a larger increase
    const { place, report, pages } = await twoRuns(
      routes.map((route) => ({ route, lcp: 1000 })),
      routes.map((route, i) => ({ route, lcp: 2000 + i * 100 })),
    );
    const facts = worseOf(await previousRunFacts(place, report, pages));
    expect(PREVIOUS_WORSE_MAX).toBe(20);
    expect(facts.worseTotal).toBe(25);
    expect(facts.compared).toBe(25);
    expect(facts.worse).toHaveLength(20);
    expect(facts.worse.map((page) => page.path)).toEqual(routes.slice(5).reverse());
  });

  it('pages with an equal LCP increase are ordered by path and width', async () => {
    const earlier = [
      { route: '/b', lcp: 1000 },
      { route: '/a', lcp: 1000, viewport: 1440 },
      { route: '/a', lcp: 1000 },
    ];
    const { place, report, pages } = await twoRuns(earlier, earlier.map((spec) => ({ ...spec, lcp: 2000 })));
    const facts = worseOf(await previousRunFacts(place, report, pages));
    expect(facts.worse.map((page) => `${page.path}@${page.viewport}`)).toEqual(['/a@375', '/a@1440', '/b@375']);
  });

  it('a page only in this run counts as new, one only in the earlier run as gone', async () => {
    const { place, report, pages } = await twoRuns(
      [{ route: '/kept', lcp: 1000 }, { route: '/old', lcp: 1000 }, { route: '/older', lcp: 1000 }],
      [{ route: '/kept', lcp: 1000 }, { route: '/new', lcp: 5000 }],
    );
    const facts = await previousRunFacts(place, report, pages);
    // a page that exists in one run only is counted and never worse (control: /new is far over every limit)
    expect(facts).toMatchObject({ compared: 1, newPages: 1, gonePages: 2, worseTotal: 0, worse: [] });
  });

  it('a credential in the path of the earlier run is redacted in worse[].path', async () => {
    const secret = 'sk0123456789abcdefsecretvalue';
    const earlier = [{ route: '/checkout', lcp: 1500, search: `?api_key=${secret}` }];
    const current = [{ route: '/checkout', lcp: 2100, search: `?api_key=${secret}` }];
    const { place, report, pages, runsDir } = await twoRuns(earlier, current);
    const facts = await previousRunFacts(place, report, pages);
    // the page is found in the earlier run only because the path of that run was redacted the way this run's was
    expect(facts).toMatchObject({ compared: 1, worseTotal: 1, worse: [{ path: '/checkout?api_key=REDACTED' }] });
    expect(JSON.stringify(facts)).not.toContain(secret);
    // control: the earlier report on disk does hold the credential, so it was the code that removed it
    expect(await readFile(join(runsDir, GROUP, EARLIER, 'report.json'), 'utf8')).toContain(secret);
  });
});

describe('previousRunFacts: no comparison, and never an error', () => {
  const specs = [{ route: '/checkout', lcp: 1500 }];

  it('no earlier run gives { none: no-earlier-run }', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    const now = await addRun(runsDir, `${GROUP}/${CURRENT}`, specs, { name: GROUP });
    expect(await previousRunFacts({ runsDir, id: CURRENT, name: GROUP }, now.report, await pagesOf(now.dir, now.report))).toEqual({ none: 'no-earlier-run' });
  });

  it('a runs directory that does not exist gives { none: no-earlier-run }', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'no-such-runs');
    const now = await addRun(join(await makeTempDir('sj-previous-'), 'runs'), CURRENT, specs);
    expect(await previousRunFacts({ runsDir, id: CURRENT, name: null }, now.report, await pagesOf(now.dir, now.report))).toEqual({ none: 'no-earlier-run' });
  });

  it('a run with no measured page gives { none: no-pages }, however many pages the earlier run has', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ route: `/r${i}`, lcp: 1000 }));
    const one = [{ route: '/r0', lcp: 1000 }];
    const { place, report } = await twoRuns(many, one);
    expect(await previousRunFacts(place, report, [])).toEqual({ none: 'no-pages' });
    // control: the same earlier run and a page in this one is a comparison, with the other 39 pages "not in this run"
    const { place: place2, report: report2, pages } = await twoRuns(many, one);
    expect(await previousRunFacts(place2, report2, pages)).toMatchObject({ compared: 1, gonePages: 39 });
  });

  it('a run folder outside the runs directory still says so when the run has no page', async () => {
    const { runsDir, report } = await twoRuns(specs, specs);
    expect(await previousRunFacts({ runsDir, id: null, name: GROUP }, report, [])).toEqual({ none: 'outside-runs-dir' });
  });

  it('an older unreadable report.json of another group is not "the earlier run" (control: one of this group is)', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    const now = await addRun(runsDir, `${GROUP}/${CURRENT}`, specs, { name: GROUP });
    await mkdir(join(runsDir, 'other-group', EARLIER), { recursive: true });
    await writeFile(join(runsDir, 'other-group', EARLIER, 'report.json'), 'not json');
    const place = { runsDir, id: CURRENT, name: GROUP };
    const pages = await pagesOf(now.dir, now.report);
    expect(await previousRunFacts(place, now.report, pages)).toEqual({ none: 'no-earlier-run' });
    await mkdir(join(runsDir, GROUP, EARLIER), { recursive: true });
    await writeFile(join(runsDir, GROUP, EARLIER, 'report.json'), 'not json');
    expect(await previousRunFacts(place, now.report, pages)).toEqual({ none: 'unreadable' });
  });

  it('an unnamed run is not told about an unreadable report.json inside a group folder, but is told about an unreadable unnamed one', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    const now = await addRun(runsDir, CURRENT, specs);
    await mkdir(join(runsDir, GROUP, EARLIER), { recursive: true });
    await writeFile(join(runsDir, GROUP, EARLIER, 'report.json'), 'not json');
    const place = { runsDir, id: CURRENT, name: null };
    const pages = await pagesOf(now.dir, now.report);
    expect(await previousRunFacts(place, now.report, pages)).toEqual({ none: 'no-earlier-run' });
    await mkdir(join(runsDir, NEWER_EARLIER), { recursive: true });
    await writeFile(join(runsDir, NEWER_EARLIER, 'report.json'), 'not json');
    expect(await previousRunFacts(place, now.report, pages)).toEqual({ none: 'unreadable' });
  });

  it('an older plan pack that cannot be read is not "the earlier run"', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    const now = await addRun(runsDir, `${GROUP}/${CURRENT}`, specs, { name: GROUP });
    await mkdir(join(runsDir, GROUP, EARLIER, 'plan'), { recursive: true });
    await writeFile(join(runsDir, GROUP, EARLIER, 'plan', 'pack.json'), 'not json');
    expect(await previousRunFacts({ runsDir, id: CURRENT, name: GROUP }, now.report, await pagesOf(now.dir, now.report))).toEqual({ none: 'no-earlier-run' });
  });

  it('a run folder outside the runs directory (place.id null) gives { none: outside-runs-dir } even when an earlier run exists', async () => {
    const { runsDir, report, pages } = await twoRuns(specs, specs);
    expect(await previousRunFacts({ runsDir, id: null, name: GROUP }, report, pages)).toEqual({ none: 'outside-runs-dir' });
  });

  it('a run of another site or command is not the earlier run', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    await addRun(runsDir, EARLIER, specs, { baseURL: 'http://other.test' });
    await addRun(runsDir, NEWER_EARLIER, specs, { command: 'crawl' });
    const now = await addRun(runsDir, CURRENT, specs);
    expect(await previousRunFacts({ runsDir, id: CURRENT, name: null }, now.report, await pagesOf(now.dir, now.report))).toEqual({ none: 'no-earlier-run' });
  });

  /** The earlier run exists and `damage` makes its report.json something that cannot be read. */
  const damaged: ReadonlyArray<readonly [string, (file: string, outside: string) => Promise<void>]> = [
    ['an earlier report.json that is a link to a file outside the run', async (file, outside) => {
      await writeFile(outside, JSON.stringify({ outside: true }));
      await rm(file);
      await symlink(outside, file);
    }],
    ['an earlier report.json of 21 MB', async (file) => {
      await truncate(file, TWENTY_MB + 1024 * 1024);
    }],
    ['an earlier report.json that is not JSON', async (file) => {
      await writeFile(file, 'this is not json');
    }],
  ];
  it.each(damaged)('%s gives { none: unreadable } and never throws', async (_name, damage) => {
    const { runsDir, place, report, pages } = await twoRuns(specs, specs);
    const outside = join(await makeTempDir('sj-previous-outside-'), 'leak.json');
    await damage(join(runsDir, GROUP, EARLIER, 'report.json'), outside);
    expect(await previousRunFacts(place, report, pages)).toEqual({ none: 'unreadable' });
  });

  it('an earlier report.json that lists but does not match the report schema gives { none: unreadable }', async () => {
    const { runsDir, place, report, pages } = await twoRuns(specs, specs);
    const file = join(runsDir, GROUP, EARLIER, 'report.json');
    const earlier = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    delete earlier.pages;
    await writeFile(file, JSON.stringify(earlier));
    expect(await previousRunFacts(place, report, pages)).toEqual({ none: 'unreadable' });
  });

  it('an unreadable run that is newer than this one is not "the earlier run" (control)', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    const now = await addRun(runsDir, `${GROUP}/${CURRENT}`, specs, { name: GROUP });
    await mkdir(join(runsDir, GROUP, '20261219-100000-a1b4'), { recursive: true });
    await writeFile(join(runsDir, GROUP, '20261219-100000-a1b4', 'report.json'), 'not json');
    expect(await previousRunFacts({ runsDir, id: CURRENT, name: GROUP }, now.report, await pagesOf(now.dir, now.report))).toEqual({ none: 'no-earlier-run' });
  });

  it('a run folder that is a link to a folder outside the runs directory is never picked', async () => {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    await addRun(runsDir, `${GROUP}/${EARLIER}`, specs, { name: GROUP });
    const now = await addRun(runsDir, `${GROUP}/${CURRENT}`, specs, { name: GROUP });
    // a real run of the same group and the same shape, outside the runs directory, linked in under the newest earlier id
    const outsideRuns = join(await makeTempDir('sj-previous-outside-'), 'runs');
    const outside = await addRun(outsideRuns, `${GROUP}/${NEWER_EARLIER}`, [{ route: '/checkout', lcp: 9999 }], { name: GROUP });
    await symlink(outside.dir, join(runsDir, GROUP, NEWER_EARLIER));
    const facts = await previousRunFacts({ runsDir, id: CURRENT, name: GROUP }, now.report, await pagesOf(now.dir, now.report));
    expect(facts).toMatchObject({ ref: `${GROUP}/${EARLIER}`, worseTotal: 0 });
    expect(JSON.stringify(facts)).not.toContain('9999');
  });
});

describe('previousRunFacts: how far back it looks', () => {
  const specs = [{ route: '/checkout', lcp: 1500 }];

  /**
   * The current run, `others` runs of another site, and the run to compare with, newest first: the match is run number
   * `others + 2` of the directory, the current run being the first.
   */
  async function matchAt(others: number): Promise<RunPlace & { facts: PreviousRun }> {
    const runsDir = join(await makeTempDir('sj-previous-'), 'runs');
    const match = '20261201-100000-a1b0';
    await addRun(runsDir, match, specs);
    for (let i = 0; i < others; i++) await addRun(runsDir, `2026120${2 + Math.floor(i / 10)}-1${String(i % 10).padStart(5, '0')}-a1b1`, specs, { baseURL: 'http://other.test' });
    const now = await addRun(runsDir, CURRENT, specs);
    const place = { runsDir, id: CURRENT, name: null };
    return { ...place, facts: await previousRunFacts(place, now.report, await pagesOf(now.dir, now.report)) };
  }

  // 0.4: the window is the shared scan's (60 run folders older than this run), not the 20 of 0.3; the sentence of the page still says 20 (task for the page writer)
  it('an earlier run of the site that is among the SCAN_FOLDERS older run folders is found, and one that is one folder further back is not', async () => {
    expect(SCAN_FOLDERS).toBe(60);
    // the match is the 60th older folder counted from the newest: 59 of another site, then the match
    expect((await matchAt(SCAN_FOLDERS - 1)).facts).toMatchObject({ ref: '20261201-100000-a1b0', how: 'command-and-base-url' });
    // and one further back it is the 61st
    expect((await matchAt(SCAN_FOLDERS)).facts).toEqual({ none: 'no-earlier-run' });
  });
});
