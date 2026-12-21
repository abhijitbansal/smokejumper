import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { comparePages, pickCompareRun } from '../src/analyze/compare';
import { listRuns } from '../src/commands/runs';
import { buildFlags, buildStats, renderFlagTable } from '../src/analyze/flags';
import type { Flag, Outlier, PageDelta, PageStats, StatusMix } from '../src/analyze/types';
import type { RunEntry } from '../src/commands/runs';
import { richReport } from './report-fixture';

const mix = (over: Partial<StatusMix> = {}): StatusMix => ({ '2xx': 30, '3xx': 0, '4xx': 0, '5xx': 0, failed: 0, other: 0, ...over });

function stat(over: Partial<PageStats> = {}): PageStats {
  return {
    key: 'a@1440',
    route: '/a',
    url: 'http://localhost:3000/a',
    path: '/a',
    viewport: 1440,
    requestLog: 'requests/a@1440.json',
    requests: 30,
    transferBytes: 409_600,
    unsizedRequests: 0,
    thirdParty: { requests: 0, transferBytes: 0, share: null, hosts: [] },
    statusMix: mix(),
    failedCount: 0,
    failed: [],
    slowest: [],
    largest: [],
    duplicates: [],
    nearDuplicates: [],
    endpoints: [],
    vitals: { lcpMs: 1000, cls: null, inpMs: null, ttfbMs: null },
    perfAudits: {},
    ...over,
  };
}

const withLcp = (lcpMs: number | null): PageStats => stat({ vitals: { lcpMs, cls: null, inpMs: null, ttfbMs: null } });
const withTransfer = (transferBytes: number | null): PageStats => stat({ transferBytes });
const endpoint = (name: string): PageStats['endpoints'][number] => ({ endpoint: name, calls: 1, maxMs: 50 });

describe('comparePages: transfer growth', () => {
  it.each([
    ['exactly 100 KB more is not growth', 409_600, 512_000, [], 102_400],
    ['one byte over 100 KB more is growth', 409_600, 512_001, ['regression-transfer'], 102_401],
    ['exactly 25 percent more is not growth', 1_024_000, 1_280_000, [], 256_000],
    ['one byte over 25 percent more is growth', 1_024_000, 1_280_001, ['regression-transfer'], 256_001],
    ['more than 100 KB but 5 percent is not growth', 4_096_000, 4_300_000, [], 204_000],
    ['growth from 0 passes the percent half', 0, 204_800, ['regression-transfer'], 204_800],
    ['growth from 0 of exactly 100 KB is not growth', 0, 102_400, [], 102_400],
    ['growth from 0 of 1 byte over 100 KB is growth', 0, 102_401, ['regression-transfer'], 102_401],
    ['a page that shrank is not a regression', 512_000, 204_800, [], -307_200],
  ])('%s', (_name, previous, current, flags, delta) => {
    const page = comparePages([withTransfer(current)], [withTransfer(previous)]).pages[0]!;
    expect(page.flags).toEqual(flags);
    expect(page.transferBytes).toEqual({ current, previous, delta });
  });

  it.each([
    ['previous', null, 5_000_000],
    ['current', 5_000_000, null],
  ])('a null size on the %s side gives no delta and no flag', (_side, previous, current) => {
    const page = comparePages([withTransfer(current)], [withTransfer(previous)]).pages[0]!;
    expect(page.flags).toEqual([]);
    expect(page.transferBytes).toBeNull();
  });
});

describe('comparePages: LCP growth', () => {
  it.each([
    ['exactly 300 ms more is not growth', 1000, 1300, [], 300],
    ['one ms over 300 ms more is growth', 1000, 1301, ['regression-lcp'], 301],
    ['exactly 30 percent more is not growth', 2000, 2600, [], 600],
    ['one ms over 30 percent more is growth', 2000, 2601, ['regression-lcp'], 601],
    ['more than 300 ms but 20 percent is not growth', 2000, 2400, [], 400],
    ['a page that got faster is not a regression', 2000, 900, [], -1100],
  ])('%s', (_name, previous, current, flags, delta) => {
    const page = comparePages([withLcp(current)], [withLcp(previous)]).pages[0]!;
    expect(page.flags).toEqual(flags);
    expect(page.lcpMs).toEqual({ current, previous, delta });
  });

  it.each([
    ['previous', null, 4000],
    ['current', 4000, null],
  ])('a null LCP on the %s side gives no delta and no flag', (_side, previous, current) => {
    const page = comparePages([withLcp(current)], [withLcp(previous)]).pages[0]!;
    expect(page.flags).toEqual([]);
    expect(page.lcpMs).toBeNull();
  });

  it('growth from a 0 ms LCP passes the percent half', () => {
    expect(comparePages([withLcp(301)], [withLcp(0)]).pages[0]!.flags).toEqual(['regression-lcp']);
  });

  it('growth from a 0 ms LCP of exactly 300 ms is not growth', () => {
    expect(comparePages([withLcp(300)], [withLcp(0)]).pages[0]!.flags).toEqual([]);
  });
});

describe('comparePages: requests, endpoints, status mix and matching', () => {
  it('reports the request counts as a delta', () => {
    const page = comparePages([stat({ requests: 35 })], [stat({ requests: 30 })]).pages[0]!;
    expect(page.requests).toEqual({ current: 35, previous: 30, delta: 5 });
    expect(page.flags).toEqual([]);
  });

  it('names the endpoints that are new and the ones that are gone', () => {
    const previous = stat({ endpoints: [endpoint('GET /api/a'), endpoint('GET /api/b')] });
    const current = stat({ endpoints: [endpoint('GET /api/a'), endpoint('GET /api/c')] });
    const page = comparePages([current], [previous]).pages[0]!;
    expect(page.endpointsNew).toEqual(['GET /api/c']);
    expect(page.endpointsGone).toEqual(['GET /api/b']);
    expect(page.flags).toEqual(['endpoint-new', 'endpoint-gone']);
  });

  it('sorts the new and the gone endpoints', () => {
    const previous = stat({ endpoints: [endpoint('GET /y'), endpoint('GET /x')] });
    const current = stat({ endpoints: [endpoint('GET /d'), endpoint('GET /c')] });
    const page = comparePages([current], [previous]).pages[0]!;
    expect(page.endpointsNew).toEqual(['GET /c', 'GET /d']);
    expect(page.endpointsGone).toEqual(['GET /x', 'GET /y']);
  });

  it('flags nothing when both pages call the same endpoints', () => {
    const same = [endpoint('GET /api/a')];
    expect(comparePages([stat({ endpoints: same })], [stat({ endpoints: same })]).pages[0]!.flags).toEqual([]);
  });

  it.each(['4xx', '5xx', 'failed'] as const)('flags a change in the %s count', (klass) => {
    const page = comparePages([stat({ statusMix: mix({ [klass]: 2 }) })], [stat({ statusMix: mix({ [klass]: 0 }) })]).pages[0]!;
    expect(page.flags).toEqual(['status-mix']);
    expect(page.statusMix).toEqual({ current: mix({ [klass]: 2 }), previous: mix({ [klass]: 0 }) });
  });

  it.each([
    ['2xx', mix({ '2xx': 31 })],
    ['3xx', mix({ '3xx': 4 })],
    ['other', mix({ other: 3 })],
  ])('one more %s response is not a status change', (_klass, current) => {
    expect(comparePages([stat({ statusMix: current })], [stat()]).pages[0]!.flags).toEqual([]);
  });

  it('matches pages by route, path and width, whatever the base URL', () => {
    const { pages } = comparePages([stat({ url: 'http://localhost:3001/a' })], [stat({ url: 'http://localhost:3000/a' })]);
    expect(pages.length).toBe(1);
  });

  it('does not match a page of another width, route or path', () => {
    const wider = comparePages([stat()], [stat({ viewport: 375, key: 'a@375' })]);
    expect(wider.pages).toEqual([]);
    expect(wider.onlyInCurrent).toEqual(['/a@1440']);
    expect(wider.onlyInCompare).toEqual(['/a@375']);
    expect(comparePages([stat()], [stat({ route: '/b', path: '/b' })]).pages).toEqual([]);
    expect(comparePages([stat({ route: '/p/[id]', path: '/p/1' })], [stat({ route: '/p/[id]', path: '/p/2' })]).pages).toEqual([]);
  });

  it('lists a page only one run has, without a flag', () => {
    const current = [stat(), stat({ route: '/new', path: '/new', key: 'new@1440' })];
    const previous = [stat(), stat({ route: '/old', path: '/old', key: 'old@1440' })];
    const result = comparePages(current, previous);
    expect(result.onlyInCurrent).toEqual(['/new@1440']);
    expect(result.onlyInCompare).toEqual(['/old@1440']);
    expect(result.pages.map((p) => p.route)).toEqual(['/a']);
  });

  it('two URLs of one route at one width are two pages', () => {
    const one = (path: string) => stat({ route: '/p/[id]', path, key: `p${path.slice(-1)}@1440` });
    const { pages } = comparePages([one('/p/1'), one('/p/2')], [one('/p/1'), one('/p/2')]);
    expect(pages.map((p) => p.path)).toEqual(['/p/1', '/p/2']);
  });

  it('follows the order of the current run and keys each delta by the current page', () => {
    const current = [stat({ route: '/z', path: '/z', key: 'z@1440' }), stat()];
    const previous = [stat(), stat({ route: '/z', path: '/z', key: 'zz@1440' })];
    const { pages } = comparePages(current, previous);
    expect(pages.map((p) => [p.page, p.route, p.path, p.viewport])).toEqual([['z@1440', '/z', '/z', 1440], ['a@1440', '/a', '/a', 1440]]);
  });

  it('compares with the first page of the previous run when it has two with the same identity', () => {
    const { pages } = comparePages([stat({ requests: 40 })], [stat({ requests: 30 }), stat({ requests: 10 })]);
    expect(pages[0]!.requests).toEqual({ current: 40, previous: 30, delta: 10 });
  });

  it('puts every rule that fired in the order of CompareFlag', () => {
    const previous = stat({ transferBytes: 409_600, vitals: { lcpMs: 1000, cls: null, inpMs: null, ttfbMs: null }, endpoints: [endpoint('GET /api/old')] });
    const current = stat({ transferBytes: 819_200, vitals: { lcpMs: 2000, cls: null, inpMs: null, ttfbMs: null }, endpoints: [endpoint('GET /api/new')], statusMix: mix({ '5xx': 1 }) });
    expect(comparePages([current], [previous]).pages[0]!.flags).toEqual(['regression-transfer', 'regression-lcp', 'endpoint-new', 'endpoint-gone', 'status-mix']);
  });
});

function entry(ref: string, command: RunEntry['command'], over: Partial<RunEntry> = {}): RunEntry {
  const [name, id] = ref.includes('/') ? ref.split('/') : [null, ref];
  return {
    id: id!, name: name ?? null, ref, dir: `/runs/${ref}`, command, verdict: command === 'plan' ? null : 'PASS',
    exitCode: command === 'plan' ? null : 0, pages: 3, findings: command === 'plan' ? null : 0,
    startedAt: '2026-12-01T00:00:00.000Z', baseURL: 'http://localhost:3000', ...over,
  };
}

describe('pickCompareRun', () => {
  const A = entry('pr-42/20261213-101500-a1b2', 'run');
  const B = entry('pr-42/20261213-100000-a1b1', 'run');
  const C = entry('20261212-090000-0002', 'plan');
  const D = entry('20261211-080000-0001', 'run');
  const E = entry('nightly/20261210-070000-0003', 'crawl');
  const F = entry('20261209-060000-0004', 'run', { baseURL: 'http://localhost:4000' });
  const runs = [A, B, C, D, E, F];
  const of = (e: RunEntry) => ({ id: e.id, name: e.name, command: e.command, baseURL: e.baseURL });

  it('takes the previous run of the same group', () => {
    expect(pickCompareRun(of(A), runs)).toEqual({ entry: B, how: 'group' });
  });

  it('falls back to the same command and base URL when the group has no earlier run, and skips a plan pack', () => {
    expect(pickCompareRun(of(B), runs)).toEqual({ entry: D, how: 'command-and-base-url' });
  });

  it('gives null when only another command, another base URL or a newer run is left', () => {
    expect(pickCompareRun(of(D), runs)).toBeNull();
    expect(pickCompareRun(of(E), runs)).toBeNull();
  });

  it('lets an unnamed run compare with a named run of the same command and base URL', () => {
    const current = { id: '20261214-000000-ffff', name: null, command: 'run' as const, baseURL: 'http://localhost:3000' };
    expect(pickCompareRun(current, runs)).toEqual({ entry: A, how: 'command-and-base-url' });
  });

  it('skips a run with no pages', () => {
    const empty = runs.map((r) => (r === B ? { ...B, pages: 0 } : r));
    expect(pickCompareRun(of(A), empty)).toEqual({ entry: D, how: 'command-and-base-url' });
  });

  it('never picks the run itself or a run with the same id', () => {
    expect(pickCompareRun(of(D), [D])).toBeNull();
  });

  it('takes the newest of several candidates', () => {
    const older = entry('20261201-000000-0001', 'run');
    const newer = entry('20261205-000000-0002', 'run');
    const current = { id: '20261210-000000-0003', name: null, command: 'run' as const, baseURL: 'http://localhost:3000' };
    expect(pickCompareRun(current, [newer, older])).toEqual({ entry: newer, how: 'command-and-base-url' });
  });

  it('skips a plan pack of the same group', () => {
    const plan = entry('pr-1/20261205-000000-0002', 'plan');
    const earlier = entry('pr-1/20261201-000000-0001', 'run');
    const current = { id: '20261210-000000-0003', name: 'pr-1', command: 'run' as const, baseURL: 'http://localhost:3000' };
    expect(pickCompareRun(current, [plan, earlier])).toEqual({ entry: earlier, how: 'group' });
  });

  it('prefers the group over a newer run of another group', () => {
    const sameGroup = entry('pr-1/20261201-000000-0001', 'run');
    const newerOther = entry('20261205-000000-0002', 'run');
    const current = { id: '20261210-000000-0003', name: 'pr-1', command: 'run' as const, baseURL: 'http://localhost:3000' };
    expect(pickCompareRun(current, [newerOther, sameGroup])).toEqual({ entry: sameGroup, how: 'group' });
  });

  it('takes the old-shape run as the earlier run of a new-shape run of the same group (D339)', async () => {
    // real entries, read from two run folders by `listRuns`
    const runsDir = join(await makeTempDir('sj-compare-'), 'runs');
    const write = async (rel: string, startedAt: string): Promise<void> => {
      const run = { id: rel.split('/').at(-1), mode: 'run', command: 'run', runName: 'pr-42', startedAt, baseURL: 'http://localhost:3000' };
      await mkdir(join(runsDir, rel), { recursive: true });
      await writeFile(join(runsDir, rel, 'report.json'), JSON.stringify({ schemaVersion: 1, run, summary: { exitCode: 0, pages: 3, findings: 0 } }));
    };
    await write('pr-42/20261219-221500-ffff', '2026-12-19T22:15:00.000Z');
    await write('pr-42/20261219-221501-dev-macbook-pro-0000', '2026-12-19T22:15:01.000Z');
    const { runs } = await listRuns(runsDir);
    const [newest, earlier] = runs;
    expect(newest?.id).toBe('20261219-221501-dev-macbook-pro-0000');
    expect(pickCompareRun(of(newest as RunEntry), runs)).toEqual({ entry: earlier, how: 'group' });
    expect(earlier?.id).toBe('20261219-221500-ffff');
    // control: the other way round, the old-shape run has nothing earlier
    expect(pickCompareRun(of(earlier as RunEntry), runs)).toBeNull();
  });
});

describe('buildFlags', () => {
  const outlier = (metric: Outlier['metric'], over: Partial<Outlier>): Outlier => ({
    metric, page: 'e@1440', route: '/e', viewport: 1440, value: 0, median: 0, mad: 0, samples: 5, direction: 'high', ...over,
  });
  const outliers: Outlier[] = [
    outlier('transfer', { value: 2_048_000, median: 435_200, samples: 6 }),
    outlier('requests', { value: 71, median: 40 }),
    outlier('lcp', { value: 1300, median: 900 }),
    outlier('latency', { value: 900, median: 120, endpoint: 'GET /api/cart' }),
  ];
  const delta = (over: Partial<PageDelta>): PageDelta => ({
    page: 'a@1440', route: '/a', path: '/a', viewport: 1440,
    requests: { current: 30, previous: 30, delta: 0 }, transferBytes: null, lcpMs: null,
    endpointsNew: [], endpointsGone: [], statusMix: { current: mix(), previous: mix() }, flags: [], ...over,
  });
  const all = delta({
    transferBytes: { current: 665_600, previous: 409_600, delta: 256_000 },
    lcpMs: { current: 1400, previous: 900, delta: 500 },
    endpointsNew: ['GET /api/extra'], endpointsGone: ['GET /api/old'],
    statusMix: { current: mix({ '4xx': 2, '5xx': 0 }), previous: mix({ '4xx': 0, '5xx': 1 }) },
    flags: ['regression-transfer', 'regression-lcp', 'endpoint-new', 'endpoint-gone', 'status-mix'],
  });

  it('gives each outlier and each compare rule a message and an id in order', () => {
    const flags = buildFlags(outliers, [all]);
    expect(flags.map((f) => [f.id, f.kind, f.message])).toEqual([
      ['F1', 'outlier-transfer', 'transfers 2000.0 KB; the median of 6 pages at 1440 px is 425.0 KB'],
      ['F2', 'outlier-requests', 'makes 71 requests; the median of 5 pages at 1440 px is 40'],
      ['F3', 'outlier-lcp', 'LCP is 1300 ms; the median of 5 pages at 1440 px is 900 ms'],
      ['F4', 'outlier-latency', 'GET /api/cart took 900 ms; its median over 5 page passes is 120 ms'],
      ['F5', 'regression-transfer', 'transfer grew from 400.0 KB to 650.0 KB (+62.5 percent)'],
      ['F6', 'regression-lcp', 'LCP grew from 900 ms to 1400 ms (+55.6 percent)'],
      ['F7', 'endpoint-new', 'GET /api/extra is new (the compare run did not call it)'],
      ['F8', 'endpoint-gone', 'GET /api/old is gone (the compare run called it)'],
      ['F9', 'status-mix', 'status mix changed: 4xx 0 to 2, 5xx 1 to 0'],
    ]);
  });

  it('carries the route, width, page key and endpoint of each flag', () => {
    const flags = buildFlags(outliers, [all]);
    expect(flags[3]).toEqual({ id: 'F4', kind: 'outlier-latency', route: '/e', viewport: 1440, page: 'e@1440', endpoint: 'GET /api/cart', message: expect.any(String) });
    expect(flags[0]).not.toHaveProperty('endpoint');
    expect(flags[6]).toMatchObject({ kind: 'endpoint-new', route: '/a', viewport: 1440, page: 'a@1440', endpoint: 'GET /api/extra' });
    expect(flags[7]).toMatchObject({ kind: 'endpoint-gone', endpoint: 'GET /api/old' });
    expect(flags[8]).not.toHaveProperty('endpoint');
  });

  it('gives one flag per new endpoint', () => {
    const flags = buildFlags([], [delta({ endpointsNew: ['GET /api/b', 'GET /api/c'], flags: ['endpoint-new'] })]);
    expect(flags.map((f) => [f.id, f.message])).toEqual([
      ['F1', 'GET /api/b is new (the compare run did not call it)'],
      ['F2', 'GET /api/c is new (the compare run did not call it)'],
    ]);
  });

  it('words growth from 0 without a percent', () => {
    const flags = buildFlags([], [delta({ transferBytes: { current: 204_800, previous: 0, delta: 204_800 }, flags: ['regression-transfer'] })]);
    expect(flags[0]!.message).toBe('transfer grew from 0.0 KB to 200.0 KB');
  });

  it('names only the status classes that changed, 4xx then 5xx then failed', () => {
    const flags = buildFlags([], [delta({
      statusMix: { current: mix({ '2xx': 99, failed: 3 }), previous: mix({ '2xx': 1, failed: 0 }) },
      flags: ['status-mix'],
    })]);
    expect(flags[0]!.message).toBe('status mix changed: failed 0 to 3');
  });

  it('gives no flag for a growth rule that has no delta behind it', () => {
    expect(buildFlags([], [delta({ flags: ['regression-transfer', 'regression-lcp'] })])).toEqual([]);
  });

  it('gives no flags for no outliers and no flagged deltas', () => {
    expect(buildFlags([], [delta({})])).toEqual([]);
  });
});

describe('buildStats', () => {
  const report = () => ({ ...richReport(), run: { ...richReport().run, id: '20261213-101500-a1b2', startedAt: '2026-12-13T10:15:00.000Z', baseURL: 'http://localhost:3100' } });
  const compareRun = { id: '20261213-100000-a1b1', ref: 'pr-42/20261213-100000-a1b1', command: 'run', baseURL: 'http://localhost:3000', startedAt: '2026-12-13T10:00:00.000Z' };
  const build = (pages: PageStats[], compare: Parameters<typeof buildStats>[0]['compare'] = null) =>
    buildStats({ report: report(), name: null, ref: null, pages, notAnalyzed: [], compare });

  it('assembles the same object for the same input', () => {
    const input = { report: report(), name: 'pr-42', ref: 'pr-42/20261213-101500-a1b2', pages: [stat()], notAnalyzed: [], compare: { run: compareRun, how: 'group' as const, pages: [stat({ requests: 31 })] } };
    const first = buildStats(input);
    expect(buildStats(input)).toEqual(first);
    const times = JSON.stringify(first).match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[.\dZ]*/g) ?? [];
    expect([...times].sort()).toEqual(['2026-12-13T10:00:00.000Z', '2026-12-13T10:15:00.000Z']);
  });

  it('takes the run fields from the report and the name and ref from the input', () => {
    const stats = buildStats({ report: report(), name: 'pr-42', ref: 'pr-42/20261213-101500-a1b2', pages: [], notAnalyzed: [{ route: '/x', viewport: 375, reason: 'no request log' }], compare: null, compareNote: 'no earlier run' });
    expect(stats.schemaVersion).toBe(1);
    expect(stats.run).toEqual({ id: '20261213-101500-a1b2', name: 'pr-42', ref: 'pr-42/20261213-101500-a1b2', command: 'run', baseURL: 'http://localhost:3100', startedAt: '2026-12-13T10:15:00.000Z' });
    expect(stats.notAnalyzed).toEqual([{ route: '/x', viewport: 375, reason: 'no request log' }]);
    expect(stats.compare).toBeNull();
    expect(stats.compareNote).toBe('no earlier run');
    expect(stats.thresholds.outlier.mads).toBe(3);
  });

  it('reads the name from the report when none is given, and null when the report has none', () => {
    const named = buildStats({ report: { ...report(), run: { ...report().run, runName: 'nightly' } }, name: null, ref: null, pages: [], notAnalyzed: [], compare: null });
    expect(named.run.name).toBe('nightly');
    expect(build([]).run.name).toBeNull();
  });

  it('has no compareNote key when there is a compare run', () => {
    const stats = build([stat()], { run: compareRun, how: 'group', pages: [stat()] });
    expect(stats).not.toHaveProperty('compareNote');
    expect(stats.compare).toMatchObject({ run: compareRun, how: 'group', onlyInCurrent: [], onlyInCompare: [] });
    expect(stats.compare!.pages).toHaveLength(1);
  });

  it('sorts the pages and reads the command of a 0.1.0 report from its mode', () => {
    const old = report();
    const crawl = { ...old, run: { ...old.run, mode: 'crawl' as const } };
    const key = (route: string, viewport: number) => stat({ route, path: route, viewport, key: `${route}@${viewport}` });
    const stats = buildStats({ report: crawl, name: null, ref: null, pages: [key('/b', 1440), key('/a', 1440), key('/a', 375)], notAnalyzed: [], compare: null });
    expect(stats.run.command).toBe('crawl');
    expect(stats.pages.map((p) => `${p.route}@${p.viewport}`)).toEqual(['/a@375', '/a@1440', '/b@1440']);
  });

  it.each([
    ['route', [['/a', '/a', 1440], ['/b', '/a', 1440], ['/c', '/a', 1440]]],
    ['path', [['/p', '/1', 1440], ['/p', '/2', 1440], ['/p', '/3', 1440]]],
    ['width', [['/p', '/1', 375], ['/p', '/1', 768], ['/p', '/1', 1440]]],
  ] as const)('sorts the pages by %s, whatever order they come in', (_by, ordered) => {
    const one = ([route, path, viewport]: readonly [string, string, number]) => stat({ route, path, viewport, key: `${route}${path}@${viewport}` });
    const orders = [[0, 1, 2], [2, 1, 0], [1, 2, 0], [1, 0, 2]];
    for (const order of orders) {
      const stats = build(order.map((i) => one(ordered[i]!)));
      expect(stats.pages.map((p) => [p.route, p.path, p.viewport])).toEqual(ordered.map((row) => [...row]));
    }
  });

  it('sorts a route before a longer route that starts with it, and by code unit', () => {
    const one = (route: string) => stat({ route, path: route, key: route });
    expect(build([one('/ab'), one('/a'), one('/B')]).pages.map((p) => p.route)).toEqual(['/B', '/a', '/ab']);
  });

  it('has no compareNote key when there is neither a compare run nor a note', () => {
    expect(build([])).not.toHaveProperty('compareNote');
  });

  it('drops a note given with a compare run', () => {
    const stats = buildStats({ report: report(), name: null, ref: null, pages: [], notAnalyzed: [], compare: { run: compareRun, how: 'flag', pages: [] }, compareNote: 'stale' });
    expect(stats).not.toHaveProperty('compareNote');
  });

  it('turns the flags of the compare into the flag list after the outliers', () => {
    const stats = build([stat({ requests: 31 })], { run: compareRun, how: 'group', pages: [stat({ transferBytes: 100_000 })] });
    expect(stats.flags.map((f) => [f.id, f.kind])).toEqual([['F1', 'regression-transfer']]);
  });
});

describe('renderFlagTable', () => {
  const flag = (over: Partial<Flag>): Flag => ({ id: 'F1', kind: 'outlier-requests', route: '/e', viewport: 1440, page: 'e@1440', message: 'm', ...over });

  it('pads each column to its widest cell', () => {
    expect(renderFlagTable([
      flag({ message: 'makes 200 requests; the median of 5 pages at 1440 px is 30' }),
      flag({ id: 'F2', kind: 'endpoint-new', route: '/a', page: 'a@1440', endpoint: 'GET /api/extra', message: 'GET /api/extra is new (the compare run did not call it)' }),
    ])).toBe([
      'ID  KIND              ROUTE  WIDTH  WHAT',
      'F1  outlier-requests  /e     1440   makes 200 requests; the median of 5 pages at 1440 px is 30',
      'F2  endpoint-new      /a     1440   GET /api/extra is new (the compare run did not call it)',
      '',
    ].join('\n'));
  });

  it('keeps a route with a newline on one line', () => {
    const text = renderFlagTable([flag({ route: '/x\nF9  fake' })]);
    expect(text.split('\n')).toHaveLength(3);
    expect(text.endsWith('\n')).toBe(true);
    expect(text).toContain('/x F9  fake');
  });

  it('keeps a message with a control sequence on one line', () => {
    const text = renderFlagTable([flag({ message: 'a\n::error::b\u001b[31m' })]);
    expect(text.split('\n')).toHaveLength(3);
    expect(text).not.toContain('\u001b');
  });

  it('is an empty string for no flags', () => {
    expect(renderFlagTable([])).toBe('');
  });
});
