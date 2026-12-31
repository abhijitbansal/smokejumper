// `smokejumper ci` through the built command (D680): it serves or starts the app, tests it as the config says and stops it.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI } from '../../ai/test/helpers/fake-openai';
import { cliBin, configYaml, OFF_THE_RUNNER, page, runCli, tempProject } from './helpers';

const NOISY = page('<p>Hello.</p><a href="/about">About</a><script>console.error("the cart could not be read")</script>', '', 'Shop');
const ABOUT = page('<p>About us.</p><a href="/">Shop</a>', '', 'About');
const SPEC = (route: string, status: string, rest = '') => `---\nroute: ${route}\npurpose: test\nviewports: [1440]\nstatus: ${status}\n${rest}---\n`;
/** A step that no rule can take, so it needs a model. */
const JOURNEY = 'flows:\n  - id: think\n    steps:\n      - Decide which of the two is the better offer\n';
const KEY = 'sk-test-0123456789abcdefghij';

/** A port nothing listens on, for an address that a config has to name before the app is there. */
const freePort = (): Promise<number> =>
  new Promise((done) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });
const isFree = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });
async function eventually(what: () => Promise<boolean> | boolean, ms = 30_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((done) => setTimeout(done, 50))) if (await what()) return true;
  return false;
}

/** A project of two plain pages, served by smokejumper itself. */
async function site(settings: { ci?: Record<string, unknown> } & Record<string, unknown> = {}, files: Record<string, string> = {}): Promise<{ cwd: string; port: number }> {
  const port = await freePort();
  const { ci, ...rest } = settings;
  const cwd = await tempProject({
    'smokejumper.config.yaml': configYaml({ baseURL: `http://127.0.0.1:${port}`, viewports: [1440], ...rest, ci: { app: { serve: 'public' }, scope: 'all', ...ci } }),
    'public/index.html': NOISY,
    'public/about.html': ABOUT,
    ...files,
  });
  return { cwd, port };
}

async function ci(cwd: string, args: string[] = [], env: Record<string, string> = {}) {
  const r = await runCli(['ci', '--json', ...args], { cwd, env: { SMOKEJUMPER_API_KEY: '', GITHUB_BASE_REF: '', HOME: cwd, SMOKEJUMPER_LOG_DIR: join(cwd, 'logs'), ...env } });
  const result = JSON.parse(r.stdout) as { exitCode: number; verdict: number; runs: Array<{ mode: string; id: string; dir: string; report: string; exitCode: number }> };
  const reports = await Promise.all(result.runs.map(async (run) => JSON.parse(await readFile(run.report, 'utf8'))));
  return { ...r, result, reports, last: r.stderr.trimEnd().split('\n').at(-1) };
}
const routes = (report: { pages: Array<{ route: string }> }) => [...new Set(report.pages.map((p) => p.route))].sort();
const sources = (report: { findings: Array<{ source: string }> }) => report.findings.map((f) => f.source);

describe('smokejumper ci', () => {
  let app: TestServer;
  let model: FakeOpenAI;
  beforeAll(async () => {
    app = await startServer({ routes: { '/': respond.html(page('<p>Signed in.</p>')) } });
    model = await startFakeOpenAI(() => ({ body: chatCompletion('{}') }));
  });
  afterAll(async () => {
    await app.close();
    await model.close();
  });

  it('crawls a served folder with no spec, fails for what it finds and frees the port', async () => {
    const { cwd, port } = await site();

    const r = await ci(cwd);

    expect(r.code).toBe(1);
    expect(r.result).toMatchObject({ exitCode: 1, verdict: 1, runs: [{ mode: 'crawl', exitCode: 1 }] });
    expect(routes(r.reports[0])).toEqual(['/', '/about']);
    expect(sources(r.reports[0])).toContain('console');
    expect(r.reports[0].run.ci).toEqual({ ai: 'off' });
    expect(r.last).toBe('smokejumper ci: failed (exit 1)');
    expect(await isFree(port)).toBe(true);
  });

  it('passes with gate off, and says in the report and its summary that it would have failed', async () => {
    const { cwd } = await site({ ci: { gate: false } });

    const r = await ci(cwd);

    expect(r.code).toBe(0);
    expect(r.result).toMatchObject({ exitCode: 0, verdict: 1 });
    expect(r.reports[0].run.ci).toEqual({ ai: 'off', gate: false });
    expect(r.reports[0].summary.exitCode).toBe(1);
    expect(await readFile(join(r.result.runs[0]!.dir, 'summary.md'), 'utf8')).toMatch(/^(#.*\n+)?\*\*Report only: this run would have failed/m);
    expect(r.last).toBe('smokejumper ci: report only: findings do not fail this job');
  });

  it('fails with gate off when no page was checked, and says why', async () => {
    const { cwd } = await site({ ci: { gate: false }, budget: { maxMinutes: 0.000001 } });

    const r = await ci(cwd);

    expect(r.result).toMatchObject({ exitCode: 2, verdict: 3, runs: [{ mode: 'crawl', exitCode: 3 }] });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: the crawl checked no page, so this job fails although ci.gate is false\n');
    expect(await readFile(join(r.result.runs[0]!.dir, 'summary.md'), 'utf8')).not.toContain('Report only');
  });

  it('still fails when the broken page has a draft only', async () => {
    const { cwd } = await site({}, { 'smokejumper/specs/home.md': SPEC('/', 'draft') });

    const r = await ci(cwd);

    expect(r.code).toBe(1);
    expect(r.result.runs.map((run) => run.mode)).toEqual(['crawl']);
  });

  it('runs the specs and then the crawl with both, each in a folder of its own, and ends with the worse of the two', async () => {
    const { cwd } = await site({ ci: { test: 'both' } }, { 'smokejumper/specs/about.md': SPEC('/about', 'approved') });

    const r = await ci(cwd);

    expect(r.result.runs.map((run) => [run.mode, run.exitCode])).toEqual([['run', 0], ['crawl', 1]]);
    expect(r.code).toBe(1);
    expect(r.result.runs[0]!.dir).not.toBe(r.result.runs[1]!.dir);
    expect(r.reports.map((report) => report.run.mode)).toEqual(['run', 'crawl']);
  });

  it('crawls with the checks of the block only, and the report names what is off', async () => {
    const { cwd } = await site({ ci: { checks: ['overflow'] } });

    const r = await ci(cwd);

    expect(r.code).toBe(0);
    expect(sources(r.reports[0])).not.toContain('console');
    expect(r.reports[0].run.looked.checks).toEqual(['overflow']);
    expect(r.stderr).toMatch(/checks switched off: .*console/);
    expect(r.last).toBe('smokejumper ci: passed');
  });

  it('gives the one key of the workflow to the provider of the config, and leaves it in no file and no line', async () => {
    const settings = { model: { baseURL: model.baseURL, apiKeyEnv: 'OPENAI_KEY' }, ci: { ai: 'on', checks: ['overflow'] } };
    const { cwd } = await site(settings, { 'smokejumper/specs/home.md': SPEC('/', 'approved', JOURNEY) });
    model.requests.length = 0;

    const r = await ci(cwd, [], { SMOKEJUMPER_API_KEY: KEY });

    expect(r.reports[0].run.ci).toEqual({ ai: 'on' });
    expect(model.requests.length).toBeGreaterThan(0);
    expect(new Set(model.requests.map((q) => q.headers.authorization))).toEqual(new Set([`Bearer ${KEY}`]));
    const written = (await readdir(cwd, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
    // the control: the search saw the report and the log
    expect(written.some((f) => f.endsWith('report.html'))).toBe(true);
    expect(written.some((f) => f.startsWith(join(cwd, 'logs')))).toBe(true);
    const holding = (await Promise.all(written.map(async (f) => ((await readFile(f)).includes(KEY) ? f : null)))).filter((f) => f !== null);
    expect(holding).toEqual([]);
    expect(r.stdout + r.stderr).not.toContain(KEY);
  });

  it('crawls another address with the headers and the sign-in of the project', async () => {
    const cwd = await tempProject({
      'smokejumper.config.yaml': configYaml({
        baseURL: 'http://127.0.0.1:9', viewports: [1440], http: { headers: { 'x-preview': 'yes' }, credentials: { username: 'ann', password: 'open-sesame' } },
        auth: { user: { storageState: 'user.json' } }, crawl: { auth: 'user' }, ci: { app: { url: app.url } },
      }),
      'user.json': JSON.stringify({ cookies: [{ name: 'who', value: 'user', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }),
    });
    app.requests.length = 0;

    const r = await ci(cwd);

    expect(r.result.runs.map((run) => run.mode)).toEqual(['crawl']);
    // the first request is the wait for the app, which has to get past the same door
    expect(app.requests[0]?.headers).toMatchObject({ 'x-preview': 'yes', authorization: `Basic ${Buffer.from('ann:open-sesame').toString('base64')}` });
    const documents = app.requests.filter((q) => q.headers['sec-fetch-dest'] === 'document');
    expect(documents.length).toBeGreaterThan(0);
    for (const { headers } of documents) expect(headers).toMatchObject({ 'x-preview': 'yes', cookie: 'who=user' });
  });

  it('names no run after a spec that cannot be run, also when an earlier run is there, and stops the app', async () => {
    // with the gate off too: a broken setup is no finding
    const { cwd, port } = await site({ ci: { gate: false } }, {
      'smokejumper/specs/home.md': SPEC('/', 'approved', 'auth: nobody\n'),
      '.smokejumper/runs/old-run/report.json': '{}\n', '.smokejumper/runs/old-run/summary.md': 'old\n', '.smokejumper/runs/latest.txt': 'old-run\n',
    });
    const output = join(cwd, 'output.txt');

    const r = await ci(cwd, [], { GITHUB_OUTPUT: output, GITHUB_WORKSPACE: cwd });

    expect(r.code).toBe(2);
    expect(r.result).toEqual({ exitCode: 2, verdict: 2, test: 'specs', runs: [] });
    expect(await readFile(output, 'utf8')).toContain('exit-code=2\nverdict=2\n');
    expect(await readFile(output, 'utf8')).not.toContain('run-id=');
    expect(await isFree(port)).toBe(true);
  });

  it('names the partial report of a run that stopped early', async () => {
    const specs = { 'smokejumper/specs/about.md': SPEC('/about', 'approved'), 'smokejumper/specs/home.md': SPEC('/', 'approved', 'auth: user\n') };
    const { cwd } = await site({ auth: { user: { storageState: 'none.json' } }, ci: { gate: false } }, specs);

    const r = await ci(cwd);

    expect(r.stderr).toContain('partial report (');
    expect(r.code).toBe(2);
    expect(r.result).toMatchObject({ exitCode: 2, verdict: 2, runs: [{ mode: 'run', exitCode: 2 }] });
    expect(r.reports[0].summary.exitCode).toBe(2);
  });

  it('ends although a server that left the app holds its output open', async () => {
    const port = await freePort();
    const cwd = await tempProject({
      'smokejumper.config.yaml': configYaml({ baseURL: `http://127.0.0.1:${port}`, ci: { app: { start: 'node leaves.mjs', waitSeconds: 3 } } }),
      'leaves.mjs': `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
const server = spawn(process.execPath, ['server.mjs'], { detached: true, stdio: 'inherit' }); writeFileSync('pid', String(server.pid)); server.unref();`,
      'server.mjs': `import { createServer } from 'node:http'; createServer((req, res) => { res.statusCode = 500; res.end(); }).listen(${port}, '127.0.0.1');`,
    });
    try {
      const r = await ci(cwd);

      expect(r.code).toBe(2);
      expect(r.stderr).toContain('still answers after the app was stopped');
      expect(await isFree(port)).toBe(false);
    } finally {
      process.kill(Number(await readFile(join(cwd, 'pid'), 'utf8')), 'SIGKILL');
    }
  });

  it('ends on SIGTERM while a served folder is tested, and starts no second run', async () => {
    const slow = await startServer({ routes: { '/slow.js': () => new Promise(() => undefined) } });
    try {
      const { cwd } = await site({ ci: { test: 'both' } }, { 'smokejumper/specs/home.md': SPEC('/', 'approved'), 'public/index.html': page('<p>x</p>', `<script src="${slow.url}/slow.js"></script>`) });
      const child = spawn(process.execPath, [cliBin, 'ci'], { cwd, stdio: 'ignore', env: { ...process.env, ...OFF_THE_RUNNER, CI: 'true', HOME: cwd, SMOKEJUMPER_BROWSER_WS: inject('wsEndpoint') } });
      const ended = new Promise<void>((done) => child.once('close', () => done()));
      expect(await eventually(() => slow.requests.length > 0)).toBe(true);
      child.kill('SIGTERM');
      await ended;

      expect(child.exitCode).toBe(143);
      const runs = (await readdir(join(cwd, '.smokejumper/runs'), { withFileTypes: true })).filter((e) => e.isDirectory());
      expect(runs).toHaveLength(1);
    } finally {
      await slow.close();
    }
  });

  it('stops the app it started when the job is cancelled while a page is open', async () => {
    const port = await freePort();
    // the page never finishes to load, so the run is still busy with it when the signal comes; the file says that a browser asked
    const server = `import { writeFileSync } from 'node:fs'; import { createServer } from 'node:http';
createServer((req, res) => { if (req.headers['sec-fetch-dest'] === 'document') { writeFileSync('asked', ''); return; } res.setHeader('content-type', 'text/html'); res.end('ok'); }).listen(${port}, '127.0.0.1');`;
    const cwd = await tempProject({
      'smokejumper.config.yaml': configYaml({ baseURL: `http://127.0.0.1:${port}`, viewports: [1440], ci: { app: { start: 'node app.mjs' } } }),
      'app.mjs': server,
    });
    const child = spawn(process.execPath, [cliBin, 'ci'], { cwd, stdio: 'ignore', env: { ...process.env, ...OFF_THE_RUNNER, CI: 'true', HOME: cwd, SMOKEJUMPER_BROWSER_WS: inject('wsEndpoint') } });
    const ended = new Promise<void>((done) => child.once('close', () => done()));

    expect(await eventually(() => existsSync(join(cwd, 'asked')))).toBe(true);
    expect(await isFree(port)).toBe(false);
    child.kill('SIGINT');
    await ended;

    expect(child.exitCode).toBe(130);
    expect(await eventually(() => isFree(port))).toBe(true);
  });
});
