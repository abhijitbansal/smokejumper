import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report, RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF, parseSpec, type Spec } from '@smokejumper/spec';
import { buildPageStats } from '../src/analyze/stats';
import {
  buildReportExtras,
  loadExtrasSources,
  NETWORK_PATH_MAX,
  NETWORK_TOP_CALLS,
  networkSummary,
  perfFacts,
  specFacts,
} from '../src/commands/report-extras';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, pageOf, reportOf, writeRun } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

const RUN_ID = '20261214-101500-a1b2';
const ORIGIN = 'http://localhost:3000';

const specOf = (id: string, frontmatter: string): Spec => parseSpec(`---\n${frontmatter}\n---\n`, `/proj/smokejumper/specs/${id}.md`, '/proj').spec;

const statsOf = (log: RequestLogEntry[], route = '/a') => buildPageStats(pageOf(route, 1440), log, []);

const twoPageRun = async (): Promise<{ dir: string; report: Report; runs: string }> => {
  const runs = await makeTempDir('sj-extras-');
  const report = reportOf(RUN_ID, [pageOf('/a', 1440), pageOf('/b', 1440)]);
  const dir = await writeRun(runs, RUN_ID, report, {
    'requests/a@1440.json': [
      entry({ url: `${ORIGIN}/a`, resourceType: 'document' }),
      entry({ url: `${ORIGIN}/api/x`, ms: 900 }),
      entry({ url: 'http://cdn.test/f.woff2', resourceType: 'font', transferBytes: 2048 }),
    ],
    'requests/b@1440.json': [entry({ url: `${ORIGIN}/b`, resourceType: 'document' })],
  });
  return { dir, report, runs };
};

describe('buildReportExtras', () => {
  it('summarises the request logs of a run folder', async () => {
    const { dir, report } = await twoPageRun();
    const extras = await buildReportExtras(dir, report);
    expect(extras.network?.pages.map((p) => [p.route, p.viewport, p.requests, p.transferBytes])).toEqual([
      ['/a', 1440, 3, 4096],
      ['/b', 1440, 1, 1024],
    ]);
    expect(extras.network?.pages[0]?.requestLog).toBe('requests/a@1440.json');
    expect(extras.network?.pages[0]?.slowest[0]).toEqual({ method: 'GET', path: '/api/x', status: 200, ms: 900, transferBytes: 1024 });
    expect(extras.network?.pages[0]?.thirdParty).toEqual({ requests: 1, transferBytes: 2048, share: 0.5 });
    expect(extras.network?.notAnalyzed).toEqual([]);
  });

  it('lists 25 of the failed calls of a run folder, not the 10 of stats.json, and redacts the type', async () => {
    const runs = await makeTempDir('sj-extras-');
    const report = reportOf(RUN_ID, [pageOf('/a', 1440)]);
    const log = Array.from({ length: 30 }, (_, i) => entry({ url: `${ORIGIN}/f${i}`, status: 500, resourceType: 'fetch?token=abc123' }));
    const dir = await writeRun(runs, RUN_ID, report, { 'requests/a@1440.json': log });
    const [page] = (await buildReportExtras(dir, report)).network?.pages ?? [];
    expect([page?.failed.length, page?.failedCount]).toEqual([25, 30]);
    expect(page?.failed[0]?.resourceType).toBe('fetch?token=REDACTED');
  });

  it('lists a page whose log is missing, with the reason', async () => {
    const { dir, report } = await twoPageRun();
    await rm(join(dir, 'requests', 'b@1440.json'));
    const extras = await buildReportExtras(dir, report);
    expect(extras.network?.notAnalyzed).toEqual([{ route: '/b', viewport: 1440, reason: 'request log not found' }]);
    expect(extras.network?.pages.map((p) => p.route)).toEqual(['/a']);
  });

  it('never reads a log through a link out of the run', async () => {
    const { dir, report } = await twoPageRun();
    const outside = await makeTempDir('sj-extras-outside-');
    await writeFile(join(outside, 'leak.json'), JSON.stringify([entry({ url: `${ORIGIN}/api/leak`, ms: 5000 })]));
    await rm(join(dir, 'requests', 'b@1440.json'));
    await symlink(join(outside, 'leak.json'), join(dir, 'requests', 'b@1440.json'));
    const extras = await buildReportExtras(dir, report);
    expect(JSON.stringify(extras)).not.toContain('/api/leak');
    expect(extras.network?.pages.map((p) => p.route)).toEqual(['/a']);
    expect(extras.network?.notAnalyzed).toEqual([{ route: '/b', viewport: 1440, reason: 'request log path outside the run directory' }]);
  });

  it('leaves network out for a run with no page pass', async () => {
    const runs = await makeTempDir('sj-extras-');
    const report = reportOf(RUN_ID, []);
    const dir = await writeRun(runs, RUN_ID, report, {});
    const extras = await buildReportExtras(dir, report);
    expect('network' in extras).toBe(false);
  });

  it('keeps network for a run whose only page has no log, so the page can say why', async () => {
    const runs = await makeTempDir('sj-extras-');
    const { requestLog: _omitted, ...bare } = pageOf('/a', 1440);
    const report = reportOf(RUN_ID, [bare]);
    const dir = await writeRun(runs, RUN_ID, report, {});
    const extras = await buildReportExtras(dir, report);
    expect(extras.network).toEqual({ pages: [], notAnalyzed: [{ route: '/a', viewport: 1440, reason: 'no request log' }] });
  });

  it('does not throw when the run folder is gone', async () => {
    const runs = await makeTempDir('sj-extras-');
    const report = reportOf(RUN_ID, [pageOf('/a', 1440)]);
    const extras = await buildReportExtras(join(runs, 'no-such-run'), report);
    expect(extras.network?.pages).toEqual([]);
    expect(extras.network?.notAnalyzed[0]?.reason).toBe('request log not found');
  });

  it('leaves network out, and does not throw, when the report cannot be read as a run', async () => {
    const { dir } = await twoPageRun();
    // a report whose page list is missing makes readRunPages throw
    const broken = { ...reportOf(RUN_ID, []), pages: undefined } as unknown as Report;
    const extras = await buildReportExtras(dir, broken);
    expect('network' in extras).toBe(false);
  });

  it('adds the spec and perf facts it is given, and neither key without them', async () => {
    const { dir, report } = await twoPageRun();
    const spec = specOf('a', 'route: /a\npurpose: Show A.\nbudgets:\n  lcpMs: 2000');
    const perf = { ...DEFAULT_PERF, gateBudgets: true, longRequests: [] };
    const given = await buildReportExtras(dir, report, { specs: [spec], perf });
    expect(given.specs).toEqual([{ route: '/a', purpose: 'Show A.', budgets: { lcpMs: 2000 } }]);
    expect(given.perf).toEqual({ heavyPageKb: 3072, gateBudgets: true, slowApiMs: 1000, slowWarnMs: 5000, slowFailMs: 10_000 });
    const none = await buildReportExtras(dir, report);
    expect('specs' in none).toBe(false);
    expect('perf' in none).toBe(false);
  });

  it('has no previous without a place (control) and one with it', async () => {
    const { dir, report, runs } = await twoPageRun();
    const earlierId = '20261213-090000-a1b1';
    const earlier = reportOf(earlierId, [pageOf('/a', 1440, { metrics: { lcpMs: 1000, cls: 0, inpMs: null, ttfbMs: 30 } }), pageOf('/b', 1440)]);
    await writeRun(runs, earlierId, earlier, { 'requests/a@1440.json': [entry({ url: `${ORIGIN}/a`, resourceType: 'document' })], 'requests/b@1440.json': [entry({ url: `${ORIGIN}/b`, resourceType: 'document' })] });
    // the current run is /a at 900 ms in `twoPageRun`; 1000 -> 900 is no regression, so the earlier run is found and nothing is worse
    const given = await buildReportExtras(dir, report, { place: { runsDir: runs, id: RUN_ID, name: null } });
    expect(given.previous).toMatchObject({ ref: earlierId, how: 'command-and-base-url', compared: 2, worseTotal: 0, worse: [] });
    const none = await buildReportExtras(dir, report);
    expect('previous' in none).toBe(false);
  });

  it('says why there is no comparison for a place with no earlier run, and for a run folder outside the runs directory', async () => {
    const { dir, report, runs } = await twoPageRun();
    expect((await buildReportExtras(dir, report, { place: { runsDir: runs, id: RUN_ID, name: null } })).previous).toEqual({ none: 'no-earlier-run' });
    expect((await buildReportExtras(dir, report, { place: { runsDir: runs, id: null, name: null } })).previous).toEqual({ none: 'outside-runs-dir' });
  });

  it('gives specs for an empty list, which is not the same as none', async () => {
    const { dir, report } = await twoPageRun();
    const extras = await buildReportExtras(dir, report, { specs: [] });
    expect(extras.specs).toEqual([]);
    expect('perf' in extras).toBe(false);
  });
});

describe('networkSummary', () => {
  const slow = (n: number): RequestLogEntry[] => Array.from({ length: n }, (_, i) => entry({ url: `${ORIGIN}/s${i + 1}`, ms: 100 * (i + 1) }));
  const bad = (n: number): RequestLogEntry[] => Array.from({ length: n }, (_, i) => entry({ url: `${ORIGIN}/f${i + 1}`, status: 500, ms: undefined }));

  const aborted = (n: number): RequestLogEntry[] => Array.from({ length: n }, (_, i) => entry({ url: `${ORIGIN}/c${i + 1}`, status: undefined, ms: undefined, failure: 'net::ERR_ABORTED' }));
  const manyStats = (log: RequestLogEntry[], route = '/a') => buildPageStats(pageOf(route, 1440), log, [], { problemCalls: 40 });

  it.each([
    { calls: 5, kept: 3 },
    { calls: 3, kept: 3 },
    { calls: 2, kept: 2 },
  ])('keeps at most three slowest calls ($calls gives $kept)', ({ calls, kept }) => {
    const [page] = networkSummary([statsOf(slow(calls))], []).pages;
    expect(NETWORK_TOP_CALLS).toBe(3);
    expect(page?.slowest).toHaveLength(kept);
  });

  it.each([
    { calls: 26, kept: 25 },
    { calls: 25, kept: 25 },
    { calls: 4, kept: 4 },
  ])('lists at most 25 failed and 25 cancelled calls of a pass, with the whole counts ($calls gives $kept)', ({ calls, kept }) => {
    const [page] = networkSummary([manyStats([...bad(calls), ...aborted(calls)])], []).pages;
    expect([page?.failed.length, page?.failedCount, page?.cancelled?.length, page?.cancelledCount]).toEqual([kept, calls, kept, calls]);
  });

  it('lists the slowest first and the failed and cancelled calls as the stats have them, with their type', () => {
    const [page] = networkSummary([statsOf([...slow(5), ...bad(2), ...aborted(1)])], []).pages;
    expect(page?.slowest.map((c) => c.path)).toEqual(['/s5', '/s4', '/s3']);
    expect(page?.failed.map((c) => [c.path, c.resourceType])).toEqual([['/f1', 'fetch'], ['/f2', 'fetch']]);
    expect(page?.cancelled).toEqual([{ method: 'GET', path: '/c1', resourceType: 'fetch', failure: 'net::ERR_ABORTED', transferBytes: 1024 }]);
  });

  it('lists at most 1,000 requests over the whole run, the failed ones before the cancelled ones', () => {
    // 30 passes of 25 failed calls are 750; 30 passes of 25 cancelled calls get the 250 that are left
    const stats = Array.from({ length: 30 }, (_, i) => manyStats([...bad(25), ...aborted(25)], `/r${i}`));
    const { pages } = networkSummary(stats, []);
    const listed = (of: 'failed' | 'cancelled'): number => pages.reduce((sum, p) => sum + (p[of]?.length ?? 0), 0);
    expect([listed('failed'), listed('cancelled')]).toEqual([750, 250]);
    expect(pages.map((p) => [p.failedCount, p.cancelledCount])).toEqual(stats.map(() => [25, 25]));
  });

  it('keeps one failed call of every failing pass when the cap is reached, so that each row can say why', () => {
    const stats = Array.from({ length: 60 }, (_, i) => manyStats(bad(25), `/r${i}`));
    const { pages } = networkSummary(stats, []);
    expect(pages.reduce((sum, p) => sum + p.failed.length, 0)).toBe(1000);
    expect(pages.every((p) => p.failed.length >= 1)).toBe(true);
    expect([pages[0]?.failed.length, pages[59]?.failed.length]).toEqual([25, 1]);
  });

  it('copies only the six fields of a call', () => {
    const stats = statsOf([entry({ url: `${ORIGIN}/api/x`, ms: 50, cacheControl: 'no-store', contentType: 'text/json', fromCache: true, contentEncoding: 'gzip' })]);
    const call = networkSummary([stats], []).pages[0]?.slowest[0] as object;
    expect(Object.keys(call).sort()).toEqual(['method', 'ms', 'path', 'status', 'transferBytes']);
  });

  it('keeps a key only when the stats have it', () => {
    const stats = statsOf([{ method: 'POST', url: `${ORIGIN}/api/t`, resourceType: 'xhr', phase: 'load', failure: 'net::ERR_FAILED' }]);
    const failed = networkSummary([stats], []).pages[0]?.failed[0];
    expect(failed).toEqual({ method: 'POST', path: '/api/t', resourceType: 'xhr', failure: 'net::ERR_FAILED' });
  });

  it('cuts a path at 300 characters', () => {
    const exact = `/${'p'.repeat(299)}`;
    const over = `/${'p'.repeat(300)}`;
    const stats = statsOf([entry({ url: `${ORIGIN}${exact}`, ms: 200 }), entry({ url: `${ORIGIN}${over}`, ms: 100 })]);
    const paths = networkSummary([stats], []).pages[0]?.slowest.map((c) => c.path);
    expect(NETWORK_PATH_MAX).toBe(300);
    expect(paths?.[0]).toBe(exact);
    expect(paths?.[1]).toBe(`${over.slice(0, 299)}…`);
    expect(paths?.[1]).toHaveLength(300);
  });

  it('cuts a method, a type and an error text that a log file makes long', () => {
    const stats = statsOf([entry({ method: 'M'.repeat(50), resourceType: 't'.repeat(50), status: undefined, failure: 'e'.repeat(500) })]);
    const [call] = networkSummary([stats], []).pages[0]?.failed ?? [];
    expect([call?.method, call?.resourceType, call?.failure]).toEqual([`${'M'.repeat(19)}…`, `${'t'.repeat(29)}…`, `${'e'.repeat(199)}…`]);
  });

  it('copies the third-party counts and not the host list', () => {
    const stats = statsOf([entry({ url: `${ORIGIN}/a`, transferBytes: 3000 }), entry({ url: 'http://cdn.test/x.js', transferBytes: 1000 })]);
    const thirdParty = networkSummary([stats], []).pages[0]?.thirdParty;
    expect(thirdParty).toEqual({ requests: 1, transferBytes: 1000, share: 0.25 });
  });

  it('gives one page per stats, in the given order, and passes notAnalyzed on', () => {
    const notAnalyzed = [{ route: '/z', viewport: 375, reason: 'no request log' }];
    const summary = networkSummary([statsOf([entry()], '/b'), statsOf([entry()], '/a')], notAnalyzed);
    expect(summary.pages.map((p) => p.route)).toEqual(['/b', '/a']);
    expect(summary.notAnalyzed).toEqual(notAnalyzed);
  });

  it('a log with no sizes gives a null transfer and a null share, not zero', () => {
    const sized = networkSummary([statsOf([entry({ url: `${ORIGIN}/a`, transferBytes: 10 }), entry({ url: 'http://cdn.test/x', transferBytes: 10 })])], []).pages[0];
    expect(sized?.requests).toBeGreaterThan(0);
    expect(sized?.thirdParty.share).toBe(0.5);
    const unsized = networkSummary([statsOf([entry({ transferBytes: undefined }), entry({ url: 'http://cdn.test/x', transferBytes: undefined })])], []).pages[0];
    expect(unsized?.requests).toBe(2);
    expect(unsized?.transferBytes).toBeNull();
    expect(unsized?.thirdParty).toEqual({ requests: 1, transferBytes: null, share: null });
  });
});

describe('specFacts', () => {
  it('takes purpose and budgets by route, the first spec id winning', () => {
    const b = specOf('b', 'route: /x\npurpose: Show B.\nbudgets:\n  cls: 0.2');
    const a = specOf('a', 'route: /x\npurpose: See http://h/?token=abc123\nbudgets:\n  lcpMs: 2000');
    expect(specFacts([b, a])).toEqual([{ route: '/x', purpose: 'See http://h/?token=REDACTED', budgets: { lcpMs: 2000 } }]);
  });

  it('gives a spec without budgets no budgets key, and lists routes in spec id order', () => {
    const z = specOf('z', 'route: /z\npurpose: Show Z.');
    const y = specOf('y', 'route: /y\npurpose: Show Y.\nbudgets:\n  transferKb: 500\n  requests: 40');
    const facts = specFacts([z, y]);
    expect(facts).toEqual([
      { route: '/y', purpose: 'Show Y.', budgets: { transferKb: 500, requests: 40 } },
      { route: '/z', purpose: 'Show Z.' },
    ]);
    expect('budgets' in (facts[1] as object)).toBe(false);
  });

  it('carries summary, criticality, tags and reviewed, and redacts a token in summary, model and harness', () => {
    const spec = specOf(
      'a',
      'route: /a\npurpose: Show A.\nsummary: Reads http://h/?token=abc123 for A.\ncriticality: high\ntags: [checkout, payments]\nreviewed:\n  at: 2026-12-19\n  model: m http://h/?token=abc123\n  harness: h http://h/?token=abc123',
    );
    expect(specFacts([spec])).toEqual([
      {
        route: '/a',
        purpose: 'Show A.',
        summary: 'Reads http://h/?token=REDACTED for A.',
        criticality: 'high',
        tags: ['checkout', 'payments'],
        reviewed: { at: '2026-12-19', model: 'm http://h/?token=REDACTED', harness: 'h http://h/?token=REDACTED' },
      },
    ]);
  });

  it('carries a reviewed with only at as exactly that, and takes the new keys from the spec with the smallest id', () => {
    const b = specOf('b', 'route: /x\npurpose: B.\nsummary: From B.\ncriticality: low');
    const a = specOf('a', 'route: /x\npurpose: A.\nreviewed: { at: 2026-01-02 }');
    expect(specFacts([b, a])).toEqual([{ route: '/x', purpose: 'A.', reviewed: { at: '2026-01-02' } }]);
  });

  it('gives a spec without the new keys none of them (control)', () => {
    const [facts] = specFacts([specOf('a', 'route: /a\npurpose: Show A.')]);
    expect(facts).toEqual({ route: '/a', purpose: 'Show A.' });
    expect(Object.keys(facts as object)).toEqual(['route', 'purpose']);
  });

  it('gives nothing for no specs', () => {
    expect(specFacts([])).toEqual([]);
  });
});

describe('perfFacts', () => {
  it('reads the page-weight threshold, the three slow limits and the gate switch', () => {
    expect(perfFacts({ ...DEFAULT_PERF, gateBudgets: false, longRequests: [] })).toEqual({ heavyPageKb: 3072, gateBudgets: false, slowApiMs: 1000, slowWarnMs: 5000, slowFailMs: 10_000 });
    expect(perfFacts({ ...DEFAULT_PERF, heavyPageKb: 500, gateBudgets: true, longRequests: [] })).toMatchObject({ heavyPageKb: 500, gateBudgets: true });
  });

  it('carries each slow limit of the config, not the default', () => {
    // three different values, so a limit read from the wrong key is seen
    const facts = perfFacts({ ...DEFAULT_PERF, slowApiMs: 1234, slowWarnMs: 2345, slowFailMs: 3456, gateBudgets: false, longRequests: [] });
    expect(facts).toMatchObject({ slowApiMs: 1234, slowWarnMs: 2345, slowFailMs: 3456 });
  });
});

describe('loadExtrasSources', () => {
  it('gives {} with no config, and prints nothing', async () => {
    const cwd = await makeTempDir('sj-extras-proj-');
    const out = fakeIo(cwd);
    expect(await loadExtrasSources(out.io, {})).toEqual({});
    expect([out.stdout(), out.stderr()]).toEqual(['', '']);
  });

  it('gives {} with a config that does not parse, and prints nothing', async () => {
    const cwd = await makeTempDir('sj-extras-proj-');
    await writeFile(join(cwd, 'smokejumper.config.yaml'), 'baseURL: https://ci:hunter2@internal.example/x\nperf: [unclosed\n');
    const out = fakeIo(cwd);
    expect(await loadExtrasSources(out.io, {})).toEqual({});
    expect([out.stdout(), out.stderr()]).toEqual(['', '']);
  });

  it('gives the specs and the perf settings of a project', async () => {
    const cwd = await makeTempDir('sj-extras-proj-');
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3000', framework: 'generic', perf: { heavyPageKb: 900, gateBudgets: true } }));
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(cwd, 'smokejumper', 'specs', 'a.md'), '---\nroute: /a\npurpose: Show A.\n---\n');
    const out = fakeIo(cwd);
    const sources = await loadExtrasSources(out.io, {});
    expect(sources.specs?.map((s) => [s.id, s.frontmatter.route])).toEqual([['a', '/a']]);
    expect(sources.perf).toMatchObject({ heavyPageKb: 900, gateBudgets: true });
    expect([out.stdout(), out.stderr()]).toEqual(['', '']);
  });

  it('follows --cwd', async () => {
    const parent = await makeTempDir('sj-extras-proj-');
    const project = join(parent, 'app');
    await mkdir(project);
    await writeFile(join(project, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3000', framework: 'generic' }));
    const sources = await loadExtrasSources(fakeIo(parent).io, { cwd: 'app' });
    expect(sources.specs).toEqual([]);
    expect(sources.perf?.heavyPageKb).toBe(3072);
  });
});
