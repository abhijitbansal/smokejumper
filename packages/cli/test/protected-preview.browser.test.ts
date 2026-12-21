import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { CLEAN_PAGE, latestRun, runCli, tempProject } from './helpers';
import { heldFiles } from './share-copy-helpers';

const SECRET = 'bypass-7d41c0e9a2';
const USER = 'ci-user';
const PASSWORD = 'basic-pw-31f8b6';
/** a header of SMOKEJUMPER_HEADERS, and the value of a cookie of a saved sign-in */
const ENV_TOKEN = 'env-token-83ab2d';
const STATE_TOKEN = 'tok-5f1c9e';
const BASIC = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;

/** Answers inner when the header is right; otherwise 401 (a page) or a dropped socket (the reachability probe). */
const needsHeader =
  (inner: RouteHandler): RouteHandler =>
  (req, res) =>
    req.headers['x-bypass'] === SECRET ? inner(req, res) : respond.status(401, 'protected')(req, res);
const dropsWithout =
  (inner: RouteHandler): RouteHandler =>
  (req, res) => {
    if (req.headers['x-bypass'] === SECRET || req.headers.authorization === BASIC) return inner(req, res);
    req.socket.destroy();
  };

/** Every file under `dir` except the Playwright traces (a trace holds the requests as sent; docs/config.md says so). */
async function textFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if ((await stat(path)).isDirectory()) {
      if (name !== 'traces') out.push(...(await textFiles(path)));
    } else if (!/\.(png|zip)$/.test(name)) out.push(path);
  }
  return out;
}

describe('protected previews through the CLI (D154)', () => {
  let app: TestServer;
  let foreign: TestServer;
  let walled: TestServer;
  let walledBasic: TestServer;
  beforeAll(async () => {
    app = await startServer({
      routes: {
        '/clean': needsHeader(respond.html(CLEAN_PAGE)),
        // a page with a finding (an image that answers 404), so that the run keeps a trace
        '/broken': needsHeader(respond.html('<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>x</h1><img src="/missing.png" alt="x" width="10" height="10"></main></body></html>')),
        '/basic': (req, res) => {
          if (req.headers.authorization === BASIC) return respond.html(CLEAN_PAGE)(req, res);
          res.writeHead(401, { 'www-authenticate': 'Basic realm="p"' });
          res.end('no');
        },
      },
    });
    foreign = await startServer({ routes: { '/clean': respond.html(CLEAN_PAGE) } });
    // drops every request that lacks the header or the credentials, the base URL included
    walled = await startServer({ routes: { '/': dropsWithout(respond.html(CLEAN_PAGE)), '/guarded': dropsWithout(respond.html(CLEAN_PAGE)) } });
    // the base URL is dropped without credentials; the page answers a Basic challenge
    walledBasic = await startServer({
      routes: {
        '/': dropsWithout(respond.html(CLEAN_PAGE)),
        '/basic': (req, res) => {
          if (req.headers.authorization === BASIC) return respond.html(CLEAN_PAGE)(req, res);
          res.writeHead(401, { 'www-authenticate': 'Basic realm="p"' });
          res.end('no');
        },
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await foreign.close();
    await walled.close();
    await walledBasic.close();
  });

  const config = (http: string, baseURL = app.url) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${baseURL}', viewports: [1440]${http === '' ? '' : `, http: ${http}`} });\n`;
  const spec = (route: string) => `---\nroute: ${route}\npurpose: test\nstatus: approved\n---\n`;
  const project = (http: string, route = '/clean', baseURL = app.url) =>
    tempProject({ 'smokejumper.config.ts': config(http, baseURL), [`smokejumper/specs/one.md`]: spec(route) }, { linkCli: true });
  const HEADERS = `{ headers: { 'X-Bypass': '${SECRET}' } }`;

  it('a page behind a required header loads when http.headers is set, and gates on the 401 without it', async () => {
    const without = await project('');
    expect((await runCli(['run'], { cwd: without })).code).toBe(1);
    expect((await latestRun(without)).report.findings.map((f: { message: string }) => f.message)).toContain('GET /clean returned 401 (document)');

    const cwd = await project(HEADERS);
    const r = await runCli(['run', '--json'], { cwd });
    expect(r.stderr).toContain('PASS');
    expect(r.code).toBe(0);
    expect((await latestRun(cwd)).report.pages[0]).toMatchObject({ route: '/clean', status: 200 });
  });

  // D357: the run records that it sent access, so `review` and `review --ingest` need not see the config or the variable again
  it('report.run.httpAccess is true when the config sends a header, and absent when it sends none (positive control)', async () => {
    const without = await project('');
    await runCli(['run'], { cwd: without });
    expect('httpAccess' in (await latestRun(without)).report.run).toBe(false);

    const withHeaders = await project(HEADERS);
    expect((await runCli(['run'], { cwd: withHeaders })).code).toBe(0);
    expect((await latestRun(withHeaders)).report.run.httpAccess).toBe(true);
  });

  it('report.run.httpAccess is true when only SMOKEJUMPER_HEADERS of the run supplied the header, and the value is not in the report', async () => {
    const cwd = await project('');
    const r = await runCli(['run'], { cwd, env: { SMOKEJUMPER_HEADERS: `X-Bypass: ${SECRET}` } });
    expect(r.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.run.httpAccess).toBe(true);
    expect(JSON.stringify(report)).not.toContain(SECRET);
  });

  it('report.run.httpAccess is true when the config has basic auth credentials', async () => {
    const cwd = await project(`{ credentials: { username: '${USER}', password: '${PASSWORD}' } }`, '/basic');
    expect((await runCli(['run'], { cwd })).code).toBe(0);
    expect((await latestRun(cwd)).report.run.httpAccess).toBe(true);
  });

  it('headers never appear in report.json, requests/*.json, any other run file, stdout or stderr (positive control: the server saw them)', async () => {
    app.requests.length = 0;
    const cwd = await project(HEADERS);
    const r = await runCli(['run', '--json', '--verbose'], { cwd });
    expect(r.code).toBe(0);
    expect(app.requests.filter((q) => q.headers['x-bypass'] === SECRET).length).toBeGreaterThan(0);
    const { dir } = await latestRun(cwd);
    const files = await textFiles(dir);
    expect(files.map((f) => f.slice(dir.length + 1))).toEqual(expect.arrayContaining(['report.json', 'report.html', 'junit.xml', 'summary.md']));
    expect((await readdir(join(dir, 'requests'))).length).toBeGreaterThan(0);
    for (const file of files) expect(await readFile(file, 'utf8'), file).not.toContain(SECRET);
    // the copy to send holds the logs and the page text packed, so they are unpacked and searched too
    const [copy] = files.filter((f) => /smokejumper-[^/]*\.html$/.test(f));
    const held = [...heldFiles(await readFile(copy as string, 'utf8'))];
    expect(held.some(([name]) => name.startsWith('requests/'))).toBe(true);
    for (const [name, bytes] of held) expect(bytes.toString('utf8'), name).not.toContain(SECRET);
    expect(r.stdout).not.toContain(SECRET);
    expect(r.stderr).not.toContain(SECRET);
  });

  it('SMOKEJUMPER_HEADERS supplies the headers when the config has none, and neither value nor name reaches the output', async () => {
    const cwd = await project('');
    const r = await runCli(['run', '--json'], { cwd, env: { SMOKEJUMPER_HEADERS: `X-Bypass: ${SECRET}\n\nx-other: 1\n` } });
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(SECRET);
    const { dir } = await latestRun(cwd);
    for (const file of await textFiles(dir)) expect(await readFile(file, 'utf8'), file).not.toContain(SECRET);
  });

  it('basic auth credentials reach the page, and the credentials never reach the run files', async () => {
    const cwd = await project(`{ credentials: { username: '${USER}', password: '${PASSWORD}' } }`, '/basic');
    const r = await runCli(['run', '--json'], { cwd });
    expect(r.code).toBe(0);
    expect((await latestRun(cwd)).report.pages[0]).toMatchObject({ route: '/basic', status: 200 });
    expect(r.stdout + r.stderr).not.toContain(PASSWORD);
    for (const file of await textFiles((await latestRun(cwd)).dir)) {
      const body = await readFile(file, 'utf8');
      expect(body, file).not.toContain(PASSWORD);
      expect(body, file).not.toContain(BASIC.slice(6));
    }
  });

  describe('the reachability check before the browser starts', () => {
    it('sends the headers: a server that drops a request without them is reachable with them', async () => {
      const dropped = await project('', '/guarded', walled.url);
      const no = await runCli(['run'], { cwd: dropped });
      expect(no.code).toBe(2);
      expect(no.stderr).toContain(`cannot reach ${walled.url}`);
      const cwd = await project(HEADERS, '/guarded', walled.url);
      const yes = await runCli(['run'], { cwd });
      expect(yes.stderr).not.toContain('cannot reach');
      expect(yes.code).toBe(0);
    });

    it('when nothing answers, exits 2 with "cannot reach" and prints neither header value nor password (Playwright call logs list them)', async () => {
      const gone = await startServer({ routes: {} });
      const goneUrl = gone.url;
      await gone.close();
      const http = `{ headers: { 'X-Bypass': '${SECRET}' }, credentials: { username: '${USER}', password: '${PASSWORD}' } }`;
      const cwd = await project(http, '/guarded', goneUrl);
      const r = await runCli(['run'], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`cannot reach ${goneUrl}`);
      expect(r.stdout + r.stderr).not.toContain(SECRET);
      expect(r.stdout + r.stderr).not.toContain(PASSWORD);
      expect(r.stdout + r.stderr).not.toContain(BASIC.slice(6));
    });

    it('sends the basic auth credentials up front, to a server that drops the base URL request without them', async () => {
      // the browser only offers them after a 401 challenge (D155), so the page itself is a challenged route
      const bare = await runCli(['run'], { cwd: await project('', '/basic', walledBasic.url) });
      expect(bare.code).toBe(2);
      expect(bare.stderr).toContain(`cannot reach ${walledBasic.url}`);
      const cwd = await project(`{ credentials: { username: '${USER}', password: '${PASSWORD}' } }`, '/basic', walledBasic.url);
      const r = await runCli(['run'], { cwd });
      expect(r.stderr).not.toContain('cannot reach');
      expect(r.code).toBe(0);
    });
  });

  describe('bad input never echoes a secret', () => {
    it('a header value with a line break is a config error (exit 2) that names the key and not the value', async () => {
      const cwd = await project(`{ headers: { 'X-Bypass': '${SECRET}\\nx-injected: 1' } }`);
      const r = await runCli(['run'], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('invalid config key "http.headers.X-Bypass"');
      expect(r.stderr).not.toContain(SECRET);
    });

    it('an unknown http key exits 2 and lists the accepted keys', async () => {
      const cwd = await project(`{ header: { 'X-Bypass': '${SECRET}' } }`);
      const r = await runCli(['run'], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('unknown config key "http.header"; accepted keys: headers, credentials, ignoreHTTPSErrors');
      expect(r.stderr).not.toContain(SECRET);
    });

    it('a bad SMOKEJUMPER_HEADERS line exits 2, naming the line and not its text', async () => {
      const cwd = await project('');
      const r = await runCli(['run'], { cwd, env: { SMOKEJUMPER_HEADERS: `X-Ok: fine\n${SECRET}` } });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('SMOKEJUMPER_HEADERS line 2 must be "Name: value"');
      expect(r.stderr).not.toContain(SECRET);
    });
  });

  describe('crawl', () => {
    it('sends the headers of a config whose baseURL is the crawled origin', async () => {
      const cwd = await tempProject({ 'smokejumper.config.ts': config(HEADERS) }, { linkCli: true });
      const r = await runCli(['crawl', `${app.url}/clean`, '--viewports', '1440', '--json'], { cwd });
      expect(r.code).toBe(0);
      expect(r.stdout + r.stderr).not.toContain(SECRET);
    });

    // F34: what a crawl with http.headers keeps. The value is in the trace's network log (a trace holds the requests as sent, docs/config.md) and in no other file of the run.
    it('keeps the header value in the network log of a trace of a page with a finding, and in no other file of the run', async () => {
      const cwd = await tempProject({ 'smokejumper.config.ts': config(HEADERS) }, { linkCli: true });
      const r = await runCli(['crawl', `${app.url}/broken`, '--viewports', '1440', '--json'], { cwd });
      expect(r.code, r.stderr).not.toBe(2);
      const { dir, report } = await latestRun(cwd);
      const traces = report.findings.map((f: { evidence: { trace?: string } }) => f.evidence.trace).filter((t: string | undefined) => t !== undefined);
      expect(traces.length, 'the page has a finding that is not suppressed, so a trace is kept').toBeGreaterThan(0);
      const read = (name: string) => execFileSync('unzip', ['-p', join(dir, traces[0] as string), name], { maxBuffer: 1 << 26 }).toString();
      expect(read('trace.network')).toContain(SECRET);
      expect(read('trace.trace').split('\n').find((line) => line.includes('"context-options"')) ?? '').not.toContain(SECRET);
      for (const file of await textFiles(dir)) expect(await readFile(file, 'utf8'), file).not.toContain(SECRET);
    });

    it('sends none of the project http values to a URL that is not the config baseURL (anonymous crawl, D152)', async () => {
      foreign.requests.length = 0;
      const cwd = await tempProject({ 'smokejumper.config.ts': config(`{ headers: { 'X-Bypass': '${SECRET}' }, credentials: { username: '${USER}', password: '${PASSWORD}' } }`) }, { linkCli: true });
      const r = await runCli(['crawl', `${foreign.url}/clean`, '--viewports', '1440'], { cwd });
      expect(r.code).toBe(0);
      expect(foreign.requests.length).toBeGreaterThan(0);
      expect(foreign.requests.filter((q) => q.headers['x-bypass'] !== undefined || q.headers.authorization !== undefined)).toEqual([]);
      expect('httpAccess' in (await latestRun(cwd)).report.run, 'an anonymous crawl sent nothing, so it records no access').toBe(false);
    });
  });

  describe('the run log (D344)', () => {
    it('holds the passes and the result of a crawl and none of the header, environment or sign-in secrets', async () => {
      const logDir = join(await makeTempDir('sj-preview-logs-'), 'logs');
      const host = new URL(app.url).hostname;
      const state = { cookies: [{ name: 'session', value: STATE_TOKEN, domain: host, path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }], origins: [] };
      const cwd = await tempProject(
        {
          'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${app.url}', viewports: [1440], http: ${HEADERS}, auth: { user: { storageState: 'auth/user.json' } } });\n`,
          'auth/user.json': JSON.stringify(state),
        },
        { linkCli: true },
      );
      app.requests.length = 0;
      const r = await runCli(['crawl', `${app.url}/clean`, '--viewports', '1440', '--auth', 'user', '--json'], {
        cwd,
        env: { SMOKEJUMPER_LOG_DIR: logDir, SMOKEJUMPER_HEADERS: `X-Extra: ${ENV_TOKEN}` },
      });
      expect(r.code).toBe(0);
      // positive controls: the page was reached with the header of the config and the one of the environment, and signed in
      const seen = app.requests.filter((q) => q.headers['x-bypass'] === SECRET && q.headers['x-extra'] === ENV_TOKEN);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.some((q) => String(q.headers.cookie).includes(STATE_TOKEN))).toBe(true);

      const { id } = await latestRun(cwd);
      const text = await readFile(join(logDir, `${id}.jsonl`), 'utf8');
      const events = text.trimEnd().split('\n').map((line) => (JSON.parse(line) as { event: string }).event);
      expect(events).toEqual(expect.arrayContaining(['start', 'run', 'pass-start', 'pass-end', 'result', 'end']));
      expect(events.at(-1)).toBe('end');
      expect(text).toContain('/clean');
      for (const secret of [SECRET, ENV_TOKEN, STATE_TOKEN]) expect(text).not.toContain(secret);
    });
  });

  describe('plan', () => {
    it('drafts a spec for a protected page when http.headers is set, and cannot plan it without', async () => {
      const without = await tempProject({ 'smokejumper.config.ts': config('') }, { linkCli: true });
      const no = await runCli(['plan', '/clean', '--no-model'], { cwd: without });
      expect(no.code).toBe(2);
      expect(no.stderr).toContain('cannot plan /clean: status 401');
      const cwd = await tempProject({ 'smokejumper.config.ts': config(HEADERS) }, { linkCli: true });
      const yes = await runCli(['plan', '/clean', '--no-model'], { cwd });
      expect(yes.code).toBe(0);
      expect((await readdir(join(cwd, 'smokejumper', 'specs'))).length).toBe(1);
      expect(yes.stdout + yes.stderr).not.toContain(SECRET);
    });
  });
});
