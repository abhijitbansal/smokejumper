import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { CLEAN_PAGE, latestRun, page, runCli, tempProject } from './helpers';

interface ReportFinding {
  source: string;
  status: string;
  gating: boolean;
  severity: string;
  details?: { ruleId?: string; band?: string };
}

const perfOf = (report: { findings: ReportFinding[] }) => report.findings.filter((f) => f.source === 'perf');
const ruleIds = (report: { findings: ReportFinding[] }) => perfOf(report).map((f) => f.details?.ruleId).sort();

/** A page that fetches a 2,500 ms API. */
const SLOW_PAGE = page('<p>Loading</p><script>fetch("/api/slow").then((r) => r.text())</script>');
/** The same, plus a head script with no `defer` that the server answers with no `Cache-Control`. */
const BUILD_PAGE = page('<p>Loading</p><script>fetch("/api/slow").then((r) => r.text())</script>', '<script src="/head.js"></script>');
/** One document and one fetch: two requests, over a budget of one. */
const FETCH_PAGE = page('<p>Loading</p><script>fetch("/api/ok").then((r) => r.text())</script>');

/** A page whose one image answers after 4.5 s: the page loads slowly and the image is a slow request. */
const IMAGE_PAGE = page('<img src="/img" alt="pixel" width="1" height="1">');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

describe('perf check on every page pass', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/slow': respond.html(SLOW_PAGE),
        '/build': respond.html(BUILD_PAGE),
        '/few': respond.html(FETCH_PAGE),
        '/plain': respond.html(CLEAN_PAGE),
        '/head.js': respond.text(200, '/* a blocking head script, no cache-control */', 'text/javascript'),
        '/api/slow': respond.delay(2500, respond.json(200, { ok: true })),
        '/api/ok': respond.json(200, { ok: true }),
        '/slow-image': respond.html(IMAGE_PAGE),
        '/img': respond.delay(4500, (_req, res) => {
          res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=600', 'content-length': String(PNG.length) });
          res.end(PNG);
        }),
      },
    });
  });
  afterAll(() => server.close());

  const config = (extra = '') =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${server.url}', viewports: [1440]${extra} });\n`;
  const spec = (route: string, extra = '', status = 'approved') => `---\nroute: ${route}\npurpose: test\nviewports: [1440]\n${extra}status: ${status}\n---\n`;
  const project = (specFile: string, configExtra = '') =>
    tempProject({ 'smokejumper.config.ts': config(configExtra), 'smokejumper/specs/page.md': specFile }, { linkCli: true });

  it('run reports a slow API call as a perf finding that does not gate', async () => {
    const cwd = await project(spec('/slow'));
    const r = await runCli(['run'], { cwd });
    expect(r.code).toBe(0);
    const { report, dir } = await latestRun(cwd);
    expect(perfOf(report).map((f) => ({ ruleId: f.details?.ruleId, severity: f.severity, gating: f.gating, status: f.status }))).toEqual([
      { ruleId: 'slow-api', severity: 'low', gating: false, status: 'new' },
    ]);
    expect(report.summary.gating).toBe(0);
    expect(await readFile(join(dir, 'junit.xml'), 'utf8')).not.toContain('<failure');
  });

  it('--dev-server skips the build audits', async () => {
    const cwd = await project(spec('/build'));
    expect((await runCli(['run'], { cwd })).code).toBe(0);
    expect(ruleIds((await latestRun(cwd)).report)).toEqual(['no-cache-static', 'render-blocking', 'slow-api']);

    expect((await runCli(['run', '--dev-server'], { cwd })).code).toBe(0);
    expect(ruleIds((await latestRun(cwd)).report)).toEqual(['slow-api']);
  });

  describe('a budget', () => {
    const budgeted = (status: string) => spec('/few', 'budgets:\n  requests: 1\n', status);

    it('does not gate by default, and the finding is a budget finding', async () => {
      const cwd = await project(budgeted('approved'));
      expect((await runCli(['run'], { cwd })).code).toBe(0);
      const { report } = await latestRun(cwd);
      expect(perfOf(report).map((f) => [f.details?.ruleId, f.gating])).toEqual([['budget-requests', false]]);
    });

    it('gates with perf.gateBudgets and an approved spec, as a failure of the perf testcase', async () => {
      const cwd = await project(budgeted('approved'), ', perf: { gateBudgets: true }');
      expect((await runCli(['run'], { cwd })).code).toBe(1);
      const { report, dir } = await latestRun(cwd);
      expect(perfOf(report).map((f) => [f.details?.ruleId, f.severity, f.gating])).toEqual([['budget-requests', 'medium', true]]);
      const junit = await readFile(join(dir, 'junit.xml'), 'utf8');
      expect(junit).toMatch(/<testcase name="perf@1440"[^>]*>\s*<failure/);
    });

    it('does not gate with perf.gateBudgets when the spec is a draft', async () => {
      const cwd = await project(budgeted('draft'), ', perf: { gateBudgets: true }');
      expect((await runCli(['run', '--spec', 'page'], { cwd })).code).toBe(0);
      const { report } = await latestRun(cwd);
      expect(perfOf(report).map((f) => [f.details?.ruleId, f.gating])).toEqual([['budget-requests', false]]);
    });
  });

  it('checks.perf.ignore suppresses a finding', async () => {
    const cwd = await project(spec('/slow', 'checks:\n  perf:\n    ignore:\n      - pattern: slow-api /api/slow\n        reason: batch job\n'));
    expect((await runCli(['run'], { cwd })).code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(perfOf(report).map((f) => [f.details?.ruleId, f.status, f.gating])).toEqual([['slow-api', 'suppressed', false]]);
  });

  // The page's one image answers after 4.5 s, so each run waits for a real 4.5 s load (the limit under test is 3 s; there is
  // nothing shorter to fake), and the two together take about 15 s with the CLI start-up: hence the timeout.
  describe('a page that loads slowly', () => {
    const slowConfig = ', perf: { slowWarnMs: 1000, slowFailMs: 3000 }';
    const slowFindings = (report: { findings: ReportFinding[] }) =>
      perfOf(report).filter((f) => String(f.details?.ruleId).startsWith('slow-') && f.details?.ruleId !== 'slow-api');

    it('run exits 1 when a page takes longer than perf.slowFailMs to load', { timeout: 60_000 }, async () => {
      const cwd = await project(spec('/slow-image'), slowConfig);
      expect((await runCli(['run'], { cwd })).code).toBe(1);
      const { report } = await latestRun(cwd);
      // a report finding has no `target`: the rule and the band say which finding it is
      expect(slowFindings(report).filter((f) => f.gating).map((f) => `${f.details?.ruleId} ${f.details?.band}`).sort()).toEqual(['slow-load fail', 'slow-request fail']);
      expect(report.summary.gating).toBe(2);
    });

    it('the same run with --dev-server exits 0 and still reports both findings', { timeout: 60_000 }, async () => {
      const cwd = await project(spec('/slow-image'), slowConfig);
      expect((await runCli(['run', '--dev-server'], { cwd })).code).toBe(0);
      const { report } = await latestRun(cwd);
      expect(slowFindings(report).map((f) => [`${f.details?.ruleId} ${f.details?.band}`, f.gating]).sort()).toEqual([['slow-load fail', false], ['slow-request fail', false]]);
      expect(report.summary.gating).toBe(0);
    });
  });

  it('a plain page has no perf finding', async () => {
    const cwd = await project(spec('/plain'));
    expect((await runCli(['run'], { cwd })).code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(perfOf(report)).toEqual([]);
    expect(report.warnings.filter((w: string) => w.includes('perf'))).toEqual([]);
    expect(report.pages.filter((p: { incomplete?: string[] }) => p.incomplete !== undefined)).toEqual([]);
  });
});
