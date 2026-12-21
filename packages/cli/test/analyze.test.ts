import { execFileSync } from 'node:child_process';
import { cp, link, lstat, mkdir, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageResult } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { AnalysisStats } from '../src/analyze/types';
import { runCli } from '../src/program';
import { entry, pageOf, reportOf, twoRuns, writeRun } from './analyze-fixture';
import { fakeIo } from './fake-io';

const OLDER_REF = 'pr-42/20261213-100000-a1b1';
const NEWER_REF = 'pr-42/20261213-101500-a1b2';
/** 20 MB, written out so a wrong constant in the code under test is not copied here */
const TWENTY_MB = 20 * 1024 * 1024;
/** What a run directory of `twoRuns` holds before `analyze` has written to it. */
const RUN_FILES = ['junit.xml', 'report.html', 'report.json', 'requests', 'summary.md'];
const FILES = ['anomalies.schema.json', 'pack.json', 'pack.md', 'stats.json'];

async function analyze(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['analyze', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

async function statsOf(runDir: string): Promise<AnalysisStats> {
  return JSON.parse(await readFile(join(runDir, 'analysis', 'stats.json'), 'utf8')) as AnalysisStats;
}

/** The report of a run directory again, with these pages; the request logs stay as they are. */
const rewriteReport = (dir: string, pages: PageResult[]) => writeRun(dirname(dir), basename(dir), reportOf(basename(dir), pages), {});

const readAnalysis = async (runDir: string): Promise<Record<string, string>> =>
  Object.fromEntries(await Promise.all(FILES.map(async (name) => [name, await readFile(join(runDir, 'analysis', name), 'utf8')] as const)));

describe('analyze writes the statistics and the pack', () => {
  it('writes stats.json and the three pack files, prints the path of pack.md and exits 0', async () => {
    const { cwd, newer } = await twoRuns();
    const f = fakeIo(cwd);
    expect(await runCli(['analyze'], f.io)).toBe(0);
    expect(f.stdout()).toBe(`${join(newer, 'analysis', 'pack.md')}\n`);
    expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(['anomalies.schema.json', 'pack.json', 'pack.md', 'stats.json']);
    expect(f.stderr()).toBe('compared with pr-42/20261213-100000-a1b1 (the previous run of group pr-42)\n');
  });

  it('compares with the previous run of the group by default', async () => {
    const { cwd, newer } = await twoRuns();
    await analyze(cwd, []);
    const stats = await statsOf(newer);
    expect(stats.compare).toMatchObject({ how: 'group', run: { ref: OLDER_REF } });
    expect(stats.flags.map((x) => [x.id, x.kind, x.endpoint])).toEqual([['F1', 'endpoint-new', 'GET /api/extra']]);
  });

  it('a second run writes the same bytes', async () => {
    const { cwd, newer } = await twoRuns();
    await analyze(cwd, []);
    const first = await readAnalysis(newer);
    await analyze(cwd, []);
    expect(await readAnalysis(newer)).toEqual(first);
    expect(first['stats.json']).toContain('"endpoint-new"');
  });

  it('compares an unnamed run with the previous run of the same command and base URL', async () => {
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const earlier = '20261212-090000-0002';
    const later = '20261213-100000-a1b1';
    await writeRun(runsDir, earlier, reportOf(earlier, [pageOf('/a', 1440)]), { 'requests/a@1440.json': [entry()] });
    const dir = await writeRun(runsDir, later, reportOf(later, [pageOf('/a', 1440)]), { 'requests/a@1440.json': [entry(), entry({ url: 'http://localhost:3000/api/extra' })] });
    const r = await analyze(cwd, []);
    const stats = await statsOf(dir);
    expect(r).toMatchObject({ code: 0, stderr: `compared with ${earlier} (the previous run of http://localhost:3100)\n` });
    expect(stats.compare).toMatchObject({ how: 'command-and-base-url', run: { ref: earlier } });
    expect(stats.flags.map((f) => f.kind)).toEqual(['endpoint-new']);
  });

  it('--print prints the table, writes stats.json only and prints its path', async () => {
    const { cwd, newer } = await twoRuns();
    const r = await analyze(cwd, ['--print']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`${join(newer, 'analysis', 'stats.json')}\n`);
    expect(await readdir(join(newer, 'analysis'))).toEqual(['stats.json']);
    expect(r.stderr).toBe(
      [
        'ID  KIND          ROUTE  WIDTH  WHAT',
        'F1  endpoint-new  /a     1440   GET /api/extra is new (the compare run did not call it)',
        'compared with pr-42/20261213-100000-a1b1 (the previous run of group pr-42)',
        '',
      ].join('\n'),
    );
  });

  it('--print says so when nothing is flagged', async () => {
    const { cwd } = await twoRuns();
    const r = await analyze(cwd, [OLDER_REF, '--print']);
    expect(r.stderr).toBe('no flagged items in 2 page passes\nnot compared: no earlier run to compare with; name one with --compare\n');
  });

  it('--quiet leaves the line that says what was compared out', async () => {
    const { cwd, newer } = await twoRuns();
    const r = await analyze(cwd, ['--quiet']);
    expect(r).toMatchObject({ code: 0, stdout: `${join(newer, 'analysis', 'pack.md')}\n`, stderr: '' });
  });

  it('--no-compare leaves the comparison out', async () => {
    const { cwd, newer } = await twoRuns();
    const r = await analyze(cwd, ['--no-compare']);
    const stats = await statsOf(newer);
    expect(r.code).toBe(0);
    expect(stats.compare).toBeNull();
    expect(stats.compareNote).toBe('comparison switched off (--no-compare)');
    expect(stats.flags).toEqual([]);
    expect(r.stderr).toBe('not compared: comparison switched off (--no-compare)\n');
  });

  it('--compare names the run to compare with', async () => {
    const { cwd, runsDir, newer } = await twoRuns();
    const id = '20261212-090000-0002';
    await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440)]), { 'requests/a@1440.json': [entry()] });
    const r = await analyze(cwd, ['--compare', id]);
    const stats = await statsOf(newer);
    expect(stats.compare).toMatchObject({ how: 'flag', run: { ref: id } });
    expect(r.stderr).toBe(`compared with ${id} (--compare)\n`);
  });

  it('--compare with the run being analyzed exits 2', async () => {
    const { cwd, newer } = await twoRuns();
    const r = await analyze(cwd, ['pr-42', '--compare', NEWER_REF]);
    expect(r).toMatchObject({ code: 2, stderr: 'error: --compare names the run being analyzed\n' });
    expect((await readdir(newer)).sort()).toEqual(RUN_FILES);
  });

  it('--compare with an unknown run exits 2 and lists the recent runs', async () => {
    const { cwd, newer } = await twoRuns();
    const r = await analyze(cwd, ['--compare', 'nope']);
    expect(r.code).toBe(2);
    expect(r.stderr.startsWith('error: --compare: unknown run "nope" in ')).toBe(true);
    expect(r.stderr).toContain(NEWER_REF);
    expect((await readdir(newer)).sort()).toEqual(RUN_FILES);
  });

  it('--compare with a run whose report is not valid JSON exits 2', async () => {
    const { cwd, runsDir } = await twoRuns();
    const id = '20261212-090000-0002';
    await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440)]), {});
    await writeFile(join(runsDir, id, 'report.json'), '{ nope');
    const r = await analyze(cwd, ['--compare', id]);
    expect(r.code).toBe(2);
    expect(r.stderr.startsWith(`error: --compare: ${join(runsDir, id, 'report.json')} is not valid JSON`)).toBe(true);
  });

  it.each([
    ['--compare, then --no-compare', ['--compare', 'pr-42', '--no-compare']],
    ['--no-compare, then --compare=<run>', ['--no-compare', '--compare=pr-42']],
  ])('--compare and --no-compare together exit 2, %s', async (_name, args) => {
    const { cwd, newer } = await twoRuns();
    const r = await analyze(cwd, args);
    expect(r).toMatchObject({ code: 2, stderr: 'error: --compare cannot be combined with --no-compare\n' });
    expect((await readdir(newer)).sort()).toEqual(RUN_FILES);
    // control: the same command with --no-compare alone runs, and writes the folder
    expect((await analyze(cwd, ['--no-compare'])).code).toBe(0);
    expect((await readdir(newer)).sort()).toEqual(['analysis', ...RUN_FILES]);
  });
});

describe('analyze reads a run directory as input', () => {
  it('a run with no report says so', async () => {
    const { cwd, runsDir } = await twoRuns();
    const id = '20261212-090000-0002';
    await mkdir(join(runsDir, id, 'plan'), { recursive: true });
    await writeFile(join(runsDir, id, 'plan', 'pack.json'), '{}');
    const r = await analyze(cwd, [id]);
    expect(r.code).toBe(2);
    expect(r.stderr.startsWith(`error: run "${id}" has no report.json`)).toBe(true);
  });

  it('a run whose pages were never visited has nothing to analyze', async () => {
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = '20261213-100000-a1b1';
    const dir = await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440, { skipped: 'time', requestLog: undefined }), pageOf('/b', 1440, { skipped: 'time', requestLog: undefined })]), {});
    const r = await analyze(cwd, []);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(
      [
        `error: no page pass with a request log to analyze in ${dir}`,
        '  /a at 1440: not visited (skipped for the time budget)',
        '  /b at 1440: not visited (skipped for the time budget)',
        '',
      ].join('\n'),
    );
    expect((await readdir(dir)).sort()).toEqual(['junit.xml', 'report.html', 'report.json', 'summary.md']);
  });

  it.each([
    [20, []],
    [21, ['  and 1 more']],
    [22, ['  and 2 more']],
  ])('lists at most 20 of %i pages that were not analyzed and counts the rest', async (count, tail) => {
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = '20261213-100000-a1b1';
    const pages = Array.from({ length: count }, (_, i) => pageOf(`/p${String(i).padStart(2, '0')}`, 1440, { skipped: 'time', requestLog: undefined }));
    const dir = await writeRun(runsDir, id, reportOf(id, pages), {});
    const r = await analyze(cwd, []);
    const lines = r.stderr.split('\n');
    expect(r.code).toBe(2);
    expect(lines[0]).toBe(`error: no page pass with a request log to analyze in ${dir}`);
    expect(lines[20]).toBe('  /p19 at 1440: not visited (skipped for the time budget)');
    expect(lines.slice(21)).toEqual([...tail, '']);
  });

  it('a corrupt request log is a warning, and the other pages are analyzed', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(newer, 'requests', 'b@1440.json'), '{ nope');
    const r = await analyze(cwd, []);
    const stats = await statsOf(newer);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: /b at 1440: requests/b@1440.json: request log is not a JSON array\n');
    expect(stats.notAnalyzed).toEqual([{ route: '/b', viewport: 1440, reason: 'request log is not a JSON array' }]);
    expect(stats.pages.map((p) => p.route)).toEqual(['/a']);
  });

  it('a missing request log is a warning', async () => {
    const { cwd, newer } = await twoRuns();
    await rm(join(newer, 'requests', 'b@1440.json'));
    const r = await analyze(cwd, []);
    const stats = await statsOf(newer);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: /b at 1440: requests/b@1440.json: request log not found\n');
    expect(stats.notAnalyzed).toEqual([{ route: '/b', viewport: 1440, reason: 'request log not found' }]);
    expect(stats.pages.map((p) => p.route)).toEqual(['/a']);
  });

  it('a request log that is a folder is a warning, not a crash', async () => {
    const { cwd, newer } = await twoRuns();
    await rm(join(newer, 'requests', 'b@1440.json'));
    await mkdir(join(newer, 'requests', 'b@1440.json'));
    const r = await analyze(cwd, []);
    const stats = await statsOf(newer);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: /b at 1440: requests/b@1440.json: request log could not be read\n');
    expect(stats.notAnalyzed).toEqual([{ route: '/b', viewport: 1440, reason: 'request log could not be read' }]);
    expect(stats.pages.map((p) => p.route)).toEqual(['/a']);
  });

  it('says how many entries of a log were not read', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(newer, 'requests', 'b@1440.json'), JSON.stringify([entry(), 7, { url: 'http://localhost:3000/x' }]));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: /b at 1440: 2 entries of requests/b@1440.json were not read\n');
    expect((await statsOf(newer)).pages.map((p) => p.route)).toEqual(['/a', '/b']);
  });

  describe('a request log path that leaves the run directory is never read', () => {
    const cases: Array<[string, (runDir: string, outside: string) => Promise<string>]> = [
      ['../outside.json', async () => '../outside.json'],
      ['an absolute path', async (_runDir, outside) => outside],
      [
        'a symbolic link',
        async (runDir, outside) => {
          await symlink(outside, join(runDir, 'requests', 'link.json'));
          return 'requests/link.json';
        },
      ],
    ];
    it.each(cases)('%s', async (_name, requestLogFor) => {
      const cwd = await makeTempDir('sj-analyze-');
      const runsDir = join(cwd, '.smokejumper', 'runs');
      const id = '20261213-100000-a1b1';
      const dir = await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440)]), { 'requests/a@1440.json': [entry()] });
      // a valid log at a place outside the run directory: if it were read, /api/leak would be in the statistics
      const outside = join(dirname(dir), 'outside.json');
      await writeFile(outside, JSON.stringify([entry({ url: 'http://localhost:3000/api/leak' })]));
      const requestLog = await requestLogFor(dir, outside);
      await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440), pageOf('/b', 1440, { requestLog })]), { 'requests/a@1440.json': [entry()] });
      const r = await analyze(cwd, []);
      const stats = await statsOf(dir);
      expect(r.code).toBe(0);
      expect(stats.notAnalyzed).toEqual([{ route: '/b', viewport: 1440, reason: 'request log path outside the run directory' }]);
      // no warning: the path is refused without opening anything, so nothing is missing or corrupt
      expect(r.stderr).toBe('not compared: no earlier run to compare with; name one with --compare\n');
      expect(JSON.stringify(stats)).not.toContain('/api/leak');
      // positive control: the page of the same run whose log is inside it is analyzed
      expect(stats.pages.map((p) => p.route)).toEqual(['/a']);
    });
  });

  it('a request log path with a control character is not read', async () => {
    const { cwd, newer } = await twoRuns();
    await rewriteReport(newer, [pageOf('/a', 1440), pageOf('/b', 1440, { requestLog: 'requests/b\n@1440.json' })]);
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect((await statsOf(newer)).notAnalyzed).toEqual([{ route: '/b', viewport: 1440, reason: 'unsafe path in report.json' }]);
    expect(r.stderr).toBe('compared with pr-42/20261213-100000-a1b1 (the previous run of group pr-42)\n');
  });

  it('a screenshot path that leaves the run directory is not kept', async () => {
    const { cwd, newer } = await twoRuns();
    await rewriteReport(newer, [pageOf('/a', 1440, { screenshot: '../../secret.png', screenshotFull: 'screenshots/a@1440-full.png' }), pageOf('/b', 1440)]);
    const r = await analyze(cwd, ['--no-compare']);
    const page = (await statsOf(newer)).pages.find((p) => p.route === '/a');
    expect(r.code).toBe(0);
    expect(page?.screenshotFull).toBe('screenshots/a@1440-full.png');
    expect(page).not.toHaveProperty('screenshot');
  });

  it('a request log over 20 MB is not read', async () => {
    const { cwd, newer } = await twoRuns();
    await truncate(join(newer, 'requests', 'b@1440.json'), TWENTY_MB + 1);
    const r = await analyze(cwd, []);
    const stats = await statsOf(newer);
    expect(r.code).toBe(0);
    expect(stats.notAnalyzed).toEqual([{ route: '/b', viewport: 1440, reason: 'request log larger than 20 MB' }]);
    expect(r.stderr).toContain('warning: /b at 1440: requests/b@1440.json: request log larger than 20 MB\n');
  });

  it('a request log of exactly 20 MB is read', async () => {
    const { cwd, newer } = await twoRuns();
    const file = join(newer, 'requests', 'b@1440.json');
    // a JSON array padded with spaces to the limit
    const body = '[]';
    await writeFile(file, body + ' '.repeat(TWENTY_MB - body.length));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect((await statsOf(newer)).notAnalyzed).toEqual([]);
  });

  it('a token or a cookie in a hand-edited run reaches no file and no stream', async () => {
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = '20261213-100000-a1b1';
    const leaky = { ...entry({ url: 'http://localhost:3000/api/me?token=abc123' }), 'set-cookie': 'sid=s3cr3t' };
    const dir = await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440)]), { 'requests/a@1440.json': [leaky, leaky] });
    const r = await analyze(cwd, []);
    const written = await readAnalysis(dir);
    expect(r.code).toBe(0);
    for (const [name, text] of [...Object.entries(written), ['stdout', r.stdout], ['stderr', r.stderr]]) {
      expect(text, name).not.toMatch(/abc123|s3cr3t/);
    }
    // control: the call is in the statistics, with its token masked
    expect(written['stats.json']).toContain('token=REDACTED');
    expect(written['pack.md']).toContain('/api/me?token=REDACTED');
  });

  it('a credential in a hand-edited report reaches no file and no stream', async () => {
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = '20261213-100000-a1b1';
    const base = reportOf(id, []);
    const report = reportOf(id, [pageOf('/a', 1440, { url: 'http://ci:hunter2@localhost:3000/a?key=k3y' })], { run: { ...base.run, baseURL: 'http://ci:hunter2@localhost:3000' } });
    const dir = await writeRun(runsDir, id, report, { 'requests/a@1440.json': [entry()] });
    const r = await analyze(cwd, []);
    const written = await readAnalysis(dir);
    expect(r.code).toBe(0);
    for (const [name, text] of [...Object.entries(written), ['stdout', r.stdout], ['stderr', r.stderr]]) {
      expect(text, name).not.toMatch(/hunter2|k3y/);
    }
    // control: the page is analyzed
    expect(written['stats.json']).toContain('"/a"');
  });

  it('a 0.1.0 run as the compare run flags no growth', async () => {
    const { cwd, older, newer } = await twoRuns();
    // no size on any call, and a report with no run.command
    await writeFile(join(older, 'requests', 'a@1440.json'), JSON.stringify([entry({ transferBytes: undefined })]));
    await writeFile(join(older, 'requests', 'b@1440.json'), JSON.stringify([entry({ transferBytes: undefined })]));
    const r = await analyze(cwd, []);
    const stats = await statsOf(newer);
    expect(r.code).toBe(0);
    expect(stats.compare?.pages.find((p) => p.route === '/a')?.transferBytes).toBeNull();
    expect(stats.flags.map((f) => f.kind)).not.toContain('regression-transfer');
    // control: the other rule still fires
    expect(stats.flags.map((f) => f.kind)).toEqual(['endpoint-new']);
  });

  // 0.4: the shared scan reads each report through the full schema, so a report that does not match it is skipped with the warning of a report that is not JSON (before, `runs` read less, picked it, and then failed to read it)
  it('a compare run whose report does not match the schema is skipped with a warning, and the run is not compared', async () => {
    const { cwd, older, newer } = await twoRuns();
    const run = { id: '20261213-100000-a1b1', mode: 'run', startedAt: '2026-12-13T10:00:00.000Z', baseURL: 'http://localhost:3000' };
    await writeFile(join(older, 'report.json'), JSON.stringify({ schemaVersion: 1, run, summary: { exitCode: 0, pages: 2, findings: 0 } }));
    const r = await analyze(cwd, []);
    const stats = await statsOf(newer);
    expect(r.code).toBe(0);
    expect(stats.compare).toBeNull();
    expect(stats.compareNote).toBe('no earlier run to compare with; name one with --compare');
    expect(r.stderr).toBe(`warning: ${OLDER_REF}: report.json could not be read\nnot compared: no earlier run to compare with; name one with --compare\n`);
  });

  it('prints the warnings of the runs scan, and compares with nothing when the earlier report is not JSON', async () => {
    const { cwd, older, newer } = await twoRuns();
    await writeFile(join(older, 'report.json'), '{ nope');
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`warning: ${OLDER_REF}: report.json could not be read\nnot compared: no earlier run to compare with; name one with --compare\n`);
    expect((await statsOf(newer)).compare).toBeNull();
  });

  it('a compare run with a missing log is a warning of the compare run', async () => {
    const { cwd, older, newer } = await twoRuns();
    await rm(join(older, 'requests', 'b@1440.json'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: compare run: /b at 1440: requests/b@1440.json: request log not found\n');
    expect((await statsOf(newer)).compare?.onlyInCurrent).toEqual(['/b@1440']);
  });

  it('a typed directory outside the runs directory is analyzed and not compared', async () => {
    const { cwd, newer } = await twoRuns();
    await cp(newer, join(cwd, 'artifact'), { recursive: true });
    const r = await analyze(cwd, ['./artifact']);
    expect(r).toMatchObject({ code: 0, stderr: 'not compared: the run directory is outside the runs directory; name one with --compare\n' });
    expect((await statsOf(join(cwd, 'artifact'))).compare).toBeNull();
  });

  it('a run directory with a control character is refused', async () => {
    const { cwd, newer } = await twoRuns();
    await cp(newer, join(cwd, 'bad\nname'), { recursive: true });
    const r = await analyze(cwd, ['./bad\nname']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('holds a control character');
    expect((await readdir(join(cwd, 'bad\nname'))).sort()).toEqual(RUN_FILES);
  });
});

describe('analyze takes the purposes from the specs', () => {
  const configText = "export default { baseURL: 'http://localhost:3000', framework: 'generic' };\n";

  it('takes the purpose of each route from the specs', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(cwd, 'smokejumper.config.mjs'), configText);
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(cwd, 'smokejumper', 'specs', 'a.md'), '---\nroute: /a\npurpose: Show A.\n---\n');
    const r = await analyze(cwd, []);
    const pack = JSON.parse(await readFile(join(newer, 'analysis', 'pack.json'), 'utf8')) as { routes: Array<{ route: string; purpose?: string }> };
    expect(r.code).toBe(0);
    expect(pack.routes.find((x) => x.route === '/a')?.purpose).toBe('Show A.');
    expect(pack.routes.find((x) => x.route === '/b')).not.toHaveProperty('purpose');
  });

  it('takes the purpose of the first spec by id for a route two specs share', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(cwd, 'smokejumper.config.mjs'), configText);
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(cwd, 'smokejumper', 'specs', 'z.md'), '---\nroute: /a\nurl: /a?variant=z\npurpose: Show Z.\n---\n');
    await writeFile(join(cwd, 'smokejumper', 'specs', 'a.md'), '---\nroute: /a\npurpose: Show A.\n---\n');
    await analyze(cwd, []);
    const pack = JSON.parse(await readFile(join(newer, 'analysis', 'pack.json'), 'utf8')) as { routes: Array<{ route: string; purpose?: string }> };
    expect(pack.routes.find((x) => x.route === '/a')?.purpose).toBe('Show A.');
  });

  it('warns about spec files that cannot be read, and still writes the pack', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(cwd, 'smokejumper.config.mjs'), configText);
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(cwd, 'smokejumper', 'specs', 'a.md'), '---\nroute: /a\npurpose: Show A.\n---\n');
    await writeFile(join(cwd, 'smokejumper', 'specs', 'bad.md'), '---\nnot: a spec\n---\n');
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: 1 spec file(s) in smokejumper/specs are invalid and were not read: their purposes are not in the pack\n');
    expect(await readdir(join(newer, 'analysis'))).toContain('pack.md');
  });

  it('a project with no config has no purposes and no warning', async () => {
    const { cwd, newer } = await twoRuns();
    const r = await analyze(cwd, []);
    const pack = JSON.parse(await readFile(join(newer, 'analysis', 'pack.json'), 'utf8')) as { routes: Array<{ purpose?: string }> };
    expect(r.stderr).toBe('compared with pr-42/20261213-100000-a1b1 (the previous run of group pr-42)\n');
    expect(pack.routes.map((x) => x.purpose)).toEqual([undefined, undefined]);
  });

  it('a config that cannot be loaded is a warning, and the pack is still written', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(cwd, 'smokejumper.config.mjs'), "throw new Error('cannot reach https://ci:hunter2@internal.example/x');\n");
    // typed as a directory: a config that throws stops every other way of naming the run (D233)
    const r = await analyze(cwd, [newer]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: purposes left out of the pack: ');
    expect(r.stderr).not.toContain('hunter2');
    expect(await readdir(join(newer, 'analysis'))).toContain('pack.md');
  });

  it('--print reads no config, so a config that cannot be loaded is no warning', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(cwd, 'smokejumper.config.mjs'), "throw new Error('boom');\n");
    const r = await analyze(cwd, [newer, '--print']);
    expect(r.code).toBe(0);
    // the same stderr as without the config: the table of the one flag, then what was compared
    expect(r.stderr).toBe(
      [
        'ID  KIND          ROUTE  WIDTH  WHAT',
        'F1  endpoint-new  /a     1440   GET /api/extra is new (the compare run did not call it)',
        'compared with pr-42/20261213-100000-a1b1 (the previous run of group pr-42)',
        '',
      ].join('\n'),
    );
  });
});

describe('analyze never writes through a symbolic link in the run folder (D270)', () => {
  const OUTSIDE_BYTES = 'not smokejumper\n';

  /** A folder next to the project, outside the run, with one file in it. */
  async function outsideFolder(): Promise<{ folder: string; file: string }> {
    const folder = await makeTempDir('sj-analyze-outside-');
    const file = join(folder, 'precious.txt');
    await writeFile(file, OUTSIDE_BYTES);
    return { folder, file };
  }

  it.each([[[]], [['--print']]])('analysis/ that is a link to a folder: exit 2 and the folder is not written (analyze %j)', async (args: string[]) => {
    const { cwd, newer } = await twoRuns();
    const { folder } = await outsideFolder();
    await symlink(folder, join(newer, 'analysis'));
    const r = await analyze(cwd, args);
    expect(r).toMatchObject({ code: 2, stdout: '', stderr: `error: ${join(newer, 'analysis')} is a symbolic link; smokejumper does not write through links in a run folder\n` });
    expect(await readdir(folder)).toEqual(['precious.txt']);
    expect(await readFile(join(folder, 'precious.txt'), 'utf8')).toBe(OUTSIDE_BYTES);
  });

  it('analysis that is a plain file: exit 2 and the file is unchanged', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(newer, 'analysis'), 'a file');
    const r = await analyze(cwd, []);
    expect(r).toMatchObject({ code: 2, stderr: `error: ${join(newer, 'analysis')} is not a folder; smokejumper cannot write its files there\n` });
    expect(await readFile(join(newer, 'analysis'), 'utf8')).toBe('a file');
  });

  it('analysis/stats.json that is a link to a file: the file is not written and the run gets a regular stats.json', async () => {
    const { cwd, newer } = await twoRuns();
    const { file } = await outsideFolder();
    await mkdir(join(newer, 'analysis'));
    await symlink(file, join(newer, 'analysis', 'stats.json'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    expect((await lstat(join(newer, 'analysis', 'stats.json'))).isFile()).toBe(true);
    expect((await statsOf(newer)).pages.map((p) => p.route)).toEqual(['/a', '/b']);
    // positive control: the other files are written, and no temporary file stays
    expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(['anomalies.schema.json', 'pack.json', 'pack.md', 'stats.json']);
  });

  it('analysis/pack.md that is a link to a file: the file is not written', async () => {
    const { cwd, newer } = await twoRuns();
    const { file } = await outsideFolder();
    await mkdir(join(newer, 'analysis'));
    await symlink(file, join(newer, 'analysis', 'pack.md'));
    expect((await analyze(cwd, [])).code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    expect((await lstat(join(newer, 'analysis', 'pack.md'))).isFile()).toBe(true);
    expect(await readFile(join(newer, 'analysis', 'pack.md'), 'utf8')).toContain('smokejumper analyze');
  });

  it('a normal run writes the four files and nothing else', async () => {
    const { cwd, newer } = await twoRuns();
    expect((await analyze(cwd, [])).code).toBe(0);
    expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(['anomalies.schema.json', 'pack.json', 'pack.md', 'stats.json']);
    expect((await readdir(newer)).sort()).toEqual([...RUN_FILES, 'analysis'].sort());
  });

  it('--print with analysis/stats.json a link to a file: the file is not written and the run gets a regular stats.json', async () => {
    const { cwd, newer } = await twoRuns();
    const { file } = await outsideFolder();
    await mkdir(join(newer, 'analysis'));
    await symlink(file, join(newer, 'analysis', 'stats.json'));
    expect((await analyze(cwd, ['--print'])).code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    expect((await lstat(join(newer, 'analysis', 'stats.json'))).isFile()).toBe(true);
    expect((await statsOf(newer)).pages.map((p) => p.route)).toEqual(['/a', '/b']);
  });

  it('analysis/pack.md that is a folder: exit 2 with a message, and stats.json is not written', async () => {
    const { cwd, newer } = await twoRuns();
    await mkdir(join(newer, 'analysis', 'pack.md'), { recursive: true });
    const r = await analyze(cwd, []);
    expect(r).toMatchObject({ code: 2, stdout: '', stderr: `error: ${join(newer, 'analysis', 'pack.md')} is a folder; smokejumper cannot replace it with a file\n` });
    expect(await readdir(join(newer, 'analysis'))).toEqual(['pack.md']);
  });

  describe('the answer file the pack tells the agent to write is never a way out of the run (D272)', () => {
    const planted = (dir: string): string => join(dir, 'analysis', 'answer.json');
    const removedWarning = (dir: string): string =>
      `warning: ${planted(dir)} was a symbolic link, a pipe or a hard link, not a plain file of this run; it was removed, so an answer written there stays in the run folder\n`;

    it('analysis/answer.json that is a link to a file: it is removed, the file is untouched and a warning says so', async () => {
      const { cwd, newer } = await twoRuns();
      const { file } = await outsideFolder();
      await mkdir(join(newer, 'analysis'));
      await symlink(file, planted(newer));
      const r = await analyze(cwd, []);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(removedWarning(newer));
      expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
      expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(FILES);
      // what the agent now writes at the path the pack names is a new file of the run
      await writeFile(planted(newer), '{}');
      expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    });

    it('analysis/answer.json that is a dangling link: it is removed too', async () => {
      const { cwd, newer } = await twoRuns();
      const { folder } = await outsideFolder();
      await mkdir(join(newer, 'analysis'));
      await symlink(join(folder, 'not-there-yet'), planted(newer));
      expect((await analyze(cwd, [])).stderr).toContain(removedWarning(newer));
      await writeFile(planted(newer), '{}');
      expect(await readdir(folder)).toEqual(['precious.txt']);
    });

    it('analysis/answer.json that is a pipe: it is removed', async () => {
      const { cwd, newer } = await twoRuns();
      await mkdir(join(newer, 'analysis'));
      execFileSync('mkfifo', [planted(newer)]);
      const r = await analyze(cwd, []);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(removedWarning(newer));
      expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(FILES);
    });

    it('analysis/answer.json that is a hard link to a file outside the run: it is removed and the file keeps its bytes', async () => {
      const { cwd, newer } = await twoRuns();
      const { file } = await outsideFolder();
      await mkdir(join(newer, 'analysis'));
      await link(file, planted(newer));
      expect((await analyze(cwd, [])).stderr).toContain(removedWarning(newer));
      await writeFile(planted(newer), '{}');
      expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    });

    it('analysis/answer.json that is a plain file of the run stays, with no warning (positive control)', async () => {
      const { cwd, newer } = await twoRuns();
      await mkdir(join(newer, 'analysis'));
      await writeFile(planted(newer), '{"mine":true}');
      const r = await analyze(cwd, []);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('warning:');
      expect(await readFile(planted(newer), 'utf8')).toBe('{"mine":true}');
    });

    it('analysis/answer.json that is a folder: exit 2, and nothing is written', async () => {
      const { cwd, newer } = await twoRuns();
      await mkdir(planted(newer), { recursive: true });
      const r = await analyze(cwd, []);
      expect(r).toMatchObject({ code: 2, stdout: '', stderr: `error: ${planted(newer)} is a folder; smokejumper cannot replace it with a file\n` });
      expect(await readdir(join(newer, 'analysis'))).toEqual(['answer.json']);
    });

    it('--print does not touch it', async () => {
      const { cwd, newer } = await twoRuns();
      const { file } = await outsideFolder();
      await mkdir(join(newer, 'analysis'));
      await symlink(file, planted(newer));
      expect((await analyze(cwd, ['--print'])).code).toBe(0);
      expect((await lstat(planted(newer))).isSymbolicLink()).toBe(true);
    });
  });

  describe('--ingest reads no run file through a link', () => {
    const ANSWER = { reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, anomalies: [] };

    /** The newer run of `twoRuns`, analyzed once so it has a pack, and an empty answer next to it. */
    async function ingestable() {
      const p = await twoRuns();
      expect((await analyze(p.cwd, [])).code).toBe(0);
      const answer = join(p.newer, 'analysis', 'answer.json');
      await writeFile(answer, JSON.stringify(ANSWER));
      const run = (): Promise<{ code: number; stdout: string; stderr: string }> => analyze(p.cwd, [p.newer, '--ingest', answer]);
      return { ...p, run };
    }

    /** Moves `name` of the run to an outside folder and leaves a link to it; returns the outside file and its bytes. */
    async function linkOut(dir: string, name: string): Promise<{ file: string; bytes: string }> {
      const { folder } = await outsideFolder();
      const file = join(folder, name.replace(/\//g, '_'));
      const bytes = await readFile(join(dir, name), 'utf8');
      await writeFile(file, bytes);
      await rm(join(dir, name));
      await symlink(file, join(dir, name));
      return { file, bytes };
    }

    it('a run that is not linked takes the answer (positive control)', async () => {
      const { newer, run } = await ingestable();
      expect((await run()).code).toBe(0);
      expect(JSON.parse(await readFile(join(newer, 'report.json'), 'utf8')).analysis.anomalies).toEqual([]);
    });

    it.each(['summary.md', 'report.json', 'analysis/pack.json'])('%s a link to a file: exit 2, nothing is written and the link stays', async (name) => {
      const { newer, run } = await ingestable();
      const outside = await linkOut(newer, name);
      const before = await readFile(join(newer, 'report.json'), 'utf8');
      const r = await run();
      expect(r).toMatchObject({ code: 2, stdout: '' });
      expect(r.stderr).toBe(`error: cannot read ${join(newer, name)}: it is a symbolic link; smokejumper does not read through links in a run folder\n`);
      expect(await readFile(outside.file, 'utf8')).toBe(outside.bytes);
      expect((await lstat(join(newer, name))).isSymbolicLink()).toBe(true);
      expect(await readFile(join(newer, 'report.json'), 'utf8')).toBe(before);
    });

    it('analysis that is a link to a folder holding a pack: the pack is not read', async () => {
      const { cwd, newer } = await ingestable();
      const { folder } = await outsideFolder();
      await rm(join(newer, 'analysis', 'answer.json'));
      const answer = join(folder, 'answer.json');
      await writeFile(answer, JSON.stringify(ANSWER));
      await writeFile(join(folder, 'pack.json'), await readFile(join(newer, 'analysis', 'pack.json'), 'utf8'));
      await rm(join(newer, 'analysis'), { recursive: true });
      await symlink(folder, join(newer, 'analysis'));
      const r = await analyze(cwd, [newer, '--ingest', answer]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`cannot read ${join(newer, 'analysis', 'pack.json')}: it is not inside the run folder`);
    });

    it('summary.md that is a folder: exit 2 and it stays', async () => {
      const { newer, run } = await ingestable();
      await rm(join(newer, 'summary.md'));
      await mkdir(join(newer, 'summary.md'));
      const r = await run();
      expect(r).toMatchObject({ code: 2, stderr: `error: cannot read ${join(newer, 'summary.md')}: it is not a regular file\n` });
    });

    it.skipIf(process.platform === 'win32')('summary.md that is a named pipe: exit 2 at once, it is never opened', async () => {
      const { newer, run } = await ingestable();
      await rm(join(newer, 'summary.md'));
      execFileSync('mkfifo', [join(newer, 'summary.md')]);
      const r = await run();
      expect(r).toMatchObject({ code: 2, stderr: `error: cannot read ${join(newer, 'summary.md')}: it is not a regular file\n` });
    }, 20_000);

    it('summary.md over 20 MB: exit 2, it is not read', async () => {
      const { newer, run } = await ingestable();
      await truncate(join(newer, 'summary.md'), TWENTY_MB + 1);
      const r = await run();
      expect(r).toMatchObject({ code: 2, stderr: `error: cannot read ${join(newer, 'summary.md')}: it is larger than 20 MB\n` });
      expect((await lstat(join(newer, 'summary.md'))).size).toBe(TWENTY_MB + 1);
    });

    it('summary.md of exactly 20 MB is read (the other side of the limit)', async () => {
      const { newer, run } = await ingestable();
      await truncate(join(newer, 'summary.md'), TWENTY_MB);
      expect((await run()).code).toBe(0);
    });

    it('report.html a link to a file: the file is not written and the run gets a regular report.html', async () => {
      const { newer, run } = await ingestable();
      const outside = await linkOut(newer, 'report.html');
      expect((await run()).code).toBe(0);
      expect(await readFile(outside.file, 'utf8')).toBe(outside.bytes);
      expect((await lstat(join(newer, 'report.html'))).isFile()).toBe(true);
      expect(await readFile(join(newer, 'report.html'), 'utf8')).not.toBe(outside.bytes);
    });
  });

  it('the default compare run skips a sibling whose report.json is a link and takes the older valid run', async () => {
    const { cwd, runsDir, newer } = await twoRuns();
    const middle = '20261213-101000-a1b9';
    const { file } = await outsideFolder();
    await writeFile(file, await readFile(join(newer, 'report.json'), 'utf8'));
    const dir = await writeRun(runsDir, `pr-42/${middle}`, reportOf(middle, [pageOf('/a', 1440)]), {});
    await rm(join(dir, 'report.json'));
    await symlink(file, join(dir, 'report.json'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`warning: pr-42/${middle}: report.json could not be read\ncompared with ${OLDER_REF} (the previous run of group pr-42)\n`);
    expect((await statsOf(newer)).compare).toMatchObject({ how: 'group', run: { ref: OLDER_REF } });
  });

  it('a screenshot that is a link to a file that does not exist (yet) is not named in the pack', async () => {
    const target = '/nonexistent-smokejumper-target/secret.png';
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = '20261213-100000-a1b1';
    const dir = await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440, { screenshot: 'screenshots/a@1440.png' })]), { 'requests/a@1440.json': [entry()] });
    await mkdir(join(dir, 'screenshots'));
    await symlink(target, join(dir, 'screenshots', 'a@1440.png'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: /a at 1440: screenshots/a@1440.png: resolves outside the run folder and is left out of the pack\n');
    expect(await readFile(join(dir, 'analysis', 'pack.md'), 'utf8')).not.toContain('a@1440.png');
  });

  it('a screenshot that is a link to a file outside the run is not named in the pack', async () => {
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = '20261213-100000-a1b1';
    const { folder } = await outsideFolder();
    const secret = join(folder, 'precious.txt');
    const dir = await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440, { screenshot: 'screenshots/a@1440.png', screenshotFull: 'screenshots/a-full@1440.png' })]), {
      'requests/a@1440.json': [entry()],
      'screenshots/a-full@1440.png': 'png bytes',
    });
    await symlink(secret, join(dir, 'screenshots', 'a@1440.png'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: /a at 1440: screenshots/a@1440.png: resolves outside the run folder and is left out of the pack\n');
    const pack = await readFile(join(dir, 'analysis', 'pack.json'), 'utf8');
    const md = await readFile(join(dir, 'analysis', 'pack.md'), 'utf8');
    for (const text of [pack, md]) {
      expect(text).not.toContain('a@1440.png');
      // positive control: the screenshot that is a file of the run is named
      expect(text).toContain('a-full@1440.png');
    }
  });
});

describe('analyze --print records what the code counted (D318)', () => {
  const NOW = new Date('2026-12-19T10:00:00.000Z');
  const readReportOf = async (dir: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Record<string, unknown>;
  const fakeNow = () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records the number of page passes and flags in report.json, and changes nothing else in it', async () => {
    const { cwd, newer } = await twoRuns();
    const before = await readReportOf(newer);
    const junit = await readFile(join(newer, 'junit.xml'), 'utf8');
    fakeNow();
    const r = await analyze(cwd, ['--print']);
    expect(r).toMatchObject({ code: 0, stdout: `${join(newer, 'analysis', 'stats.json')}\n` });
    const stats = await statsOf(newer);
    // the run has two page passes (/a and /b at 1440) and one flag (GET /api/extra is new)
    expect(stats.flags).toHaveLength(1);
    const { analysisStats, ...rest } = await readReportOf(newer);
    expect(analysisStats).toEqual({ computedAt: NOW.toISOString(), passes: 2, flags: stats.flags.length });
    expect(rest).toEqual(before);
    expect(await readFile(join(newer, 'junit.xml'), 'utf8')).toBe(junit);
  });

  it('renders report.html again', async () => {
    const { cwd, newer } = await twoRuns();
    expect(await readFile(join(newer, 'report.html'), 'utf8')).toBe('<html></html>');
    await analyze(cwd, ['--print']);
    expect(await readFile(join(newer, 'report.html'), 'utf8')).toContain('<!doctype html>');
  });

  it('the page it renders says what changed since the previous run, and the first run of a group says there is none (D337)', async () => {
    const { cwd, newer, older } = await twoRuns();
    await analyze(cwd, ['--print']);
    const html = await readFile(join(newer, 'report.html'), 'utf8');
    expect(html).toContain('data-part="perf-previous"');
    expect(html).toContain(`Compared with run ${OLDER_REF}, the previous run of this group`);
    await analyze(cwd, [OLDER_REF, '--print']);
    const first = await readFile(join(older, 'report.html'), 'utf8');
    expect(first).toContain('data-part="perf-previous-none"');
    expect(first).not.toContain('data-part="perf-previous"');
  });

  it('on a run with nothing odd records 0 flags', async () => {
    const { cwd, older } = await twoRuns();
    const r = await analyze(cwd, [OLDER_REF, '--print']);
    expect(r.stderr).toContain('no flagged items');
    expect(await readReportOf(older)).toMatchObject({ analysisStats: { passes: 2, flags: 0 } });
  });

  it('twice with the same clock writes the same report.json', async () => {
    const { cwd, newer } = await twoRuns();
    fakeNow();
    await analyze(cwd, ['--print']);
    const first = await readFile(join(newer, 'report.json'));
    await analyze(cwd, ['--print']);
    expect((await readFile(join(newer, 'report.json'))).equals(first)).toBe(true);
  });

  it('without --print the report is not touched', async () => {
    const { cwd, newer } = await twoRuns();
    const before = await readFile(join(newer, 'report.json'));
    await analyze(cwd, []);
    expect((await readFile(join(newer, 'report.json'))).equals(before)).toBe(true);
  });

  it('a later --ingest keeps analysisStats', async () => {
    const { cwd, newer } = await twoRuns();
    await analyze(cwd, []);
    await analyze(cwd, ['--print']);
    const answer = join(newer, 'analysis', 'answer.json');
    const anomaly = {
      route: '/a',
      viewport: 1440,
      kind: 'n-plus-one',
      severity: 'medium',
      confidence: 'high',
      title: 'One request per plan',
      evidence: 'GET /api/extra is called once for each plan card.',
      suggestion: 'Fetch the plans in one call.',
      cites: ['F1', 'requests/a@1440.json'],
    };
    await writeFile(answer, JSON.stringify({ reviewer: { model: 'm' }, anomalies: [anomaly] }));
    expect((await analyze(cwd, [newer, '--ingest', answer])).code).toBe(0);
    expect(await readReportOf(newer)).toMatchObject({ analysisStats: { passes: 2, flags: 1 }, analysis: { anomalies: [anomaly] } });
  });
});

describe('analyze flags', () => {
  it('an unknown flag exits 2 and lists the accepted ones', async () => {
    const { cwd } = await twoRuns();
    const r = await analyze(cwd, ['--bogus']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('accepted options for analyze: --compare <run>, --no-compare, --print, --ingest <file>');
  });
});
