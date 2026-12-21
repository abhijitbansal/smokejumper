import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, page, runCli, tempProject } from './helpers';

const UNLABELLED = '<form><input id="email" name="email" type="email"></form>';
const WIDE_TABLE = '<table style="width:900px"><tr><td>wide</td></tr></table>';

describe('baseline command and baseline-aware runs', () => {
  let server: TestServer;
  let extraBug = false;
  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/page': (req, res) => respond.html(page(UNLABELLED + (extraBug ? WIDE_TABLE : '')))(req, res),
        '/other': respond.html(page(WIDE_TABLE)),
        '/members': respond.redirect('/login'),
        '/login': respond.html(page('<h1>Sign in</h1>')),
      },
    });
  });
  afterAll(() => server.close());

  // the gate is on unless a test says otherwise (D408): most tests here need the accessibility finding to fail the run
  const config = (url: string, gate = true) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${url}', viewports: [375], checks: { a11y: { gate: ${gate} } } });\n`;
  const spec = (route: string, extra = '') => `---\nroute: ${route}\npurpose: test\n${extra}status: approved\n---\n`;
  const project = (files: Record<string, string> = {}) =>
    tempProject({ 'smokejumper.config.ts': config(server.url), 'smokejumper/specs/page.md': spec('/page'), ...files }, { linkCli: true });

  it('records the current findings, exits 0 and tells how many; a later run exits 0 with them marked baseline', async () => {
    extraBug = false;
    const cwd = await project();
    expect((await runCli(['run'], { cwd })).code).toBe(1);

    const base = await runCli(['baseline'], { cwd });
    expect(base.code).toBe(0);
    expect(base.stderr).toContain('baseline: wrote 1 finding');
    const file = JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8'));
    expect(file).toMatchObject({ version: 1, entries: [{ source: 'a11y', route: '/page' }] });
    expect(file.entries[0].fingerprint).toMatch(/^[0-9a-f]{64}$/);

    const after = await runCli(['run'], { cwd });
    expect(after.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { source: string; status: string; gating: boolean }) => [f.source, f.status, f.gating])).toEqual([['a11y', 'baseline', false]]);
    expect(report.summary).toMatchObject({ baseline: 1, new: 0, gating: 0, exitCode: 0 });
  });

  // D408: a baseline accepts a finding by its fingerprint, which does not say whether the finding gates
  it.each([
    ['recorded with the gate on, read with the default', true, false],
    ['recorded with the default, read with the gate on', false, true],
  ])('an accepted accessibility finding stays accepted: %s', async (_name, recorded, read) => {
    extraBug = false;
    const cwd = await project({ 'smokejumper.config.ts': config(server.url, recorded) });
    expect((await runCli(['baseline'], { cwd })).code).toBe(0);
    await writeFile(join(cwd, 'smokejumper.config.ts'), config(server.url, read));

    expect((await runCli(['run'], { cwd })).code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { source: string; status: string; gating: boolean }) => [f.source, f.status, f.gating])).toEqual([['a11y', 'baseline', false]]);
  });

  it('a new bug after the baseline exits 1 and only that finding is new', async () => {
    extraBug = false;
    const cwd = await project();
    await runCli(['baseline'], { cwd });
    extraBug = true;
    try {
      const r = await runCli(['run'], { cwd });
      expect(r.code).toBe(1);
      const { report } = await latestRun(cwd);
      const byStatus = Object.fromEntries(report.findings.map((f: { source: string; status: string }) => [f.source, f.status]));
      expect(byStatus).toEqual({ a11y: 'baseline', overflow: 'new' });
      expect(report.summary).toMatchObject({ baseline: 1, new: 1, gating: 1, exitCode: 1 });
    } finally {
      extraBug = false;
    }
  });

  it('a crawl also reads the baseline file', async () => {
    extraBug = false;
    const cwd = await project();
    await runCli(['baseline'], { cwd });
    const r = await runCli(['crawl', `${server.url}/page`, '--viewports', '375'], { cwd });
    expect(r.code).toBe(0);
    expect((await latestRun(cwd)).report.summary).toMatchObject({ baseline: 1, gating: 0 });
  });

  // H7: a baseline and a crawl make no model client, so their report does not list the key variable as read, though it is set
  it('lists no model key variable in the report of a baseline or a crawl, which call no model', async () => {
    extraBug = false;
    const cwd = await project();
    const env = { SMOKEJUMPER_API_KEY: 'a-key-that-is-never-sent' };

    expect((await runCli(['baseline'], { cwd, env })).code).toBe(0);
    expect((await latestRun(cwd)).report.run.config.env).not.toContain('SMOKEJUMPER_API_KEY');
    expect((await runCli(['crawl', `${server.url}/page`, '--viewports', '375'], { cwd, env })).code).toBe(0);
    expect((await latestRun(cwd)).report.run.config.env).not.toContain('SMOKEJUMPER_API_KEY');
  });

  it('--spec records only the findings of the matching specs', async () => {
    const cwd = await project({ 'smokejumper/specs/other.md': spec('/other') });
    const r = await runCli(['baseline', '--spec', 'oth*'], { cwd });
    expect(r.code).toBe(0);
    const file = JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8'));
    expect(file.entries.map((e: { route: string; source: string }) => `${e.source} ${e.route}`)).toEqual(['overflow /other']);
  });

  describe('merging into an existing baseline file', () => {
    const baselineFile = (cwd: string) => join(cwd, 'smokejumper', 'baseline.json');
    /** `<source> <route>` of every entry, sorted: the file orders them by fingerprint, which says nothing here. */
    const entriesOf = async (cwd: string): Promise<string[]> =>
      (JSON.parse(await readFile(baselineFile(cwd), 'utf8')) as { entries: Array<{ source: string; route: string }> }).entries
        .map((e) => `${e.source} ${e.route}`)
        .sort();
    /** A baseline that holds one entry for a route no spec covers any more. */
    const GONE = {
      version: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      entries: [{ fingerprint: 'f'.repeat(64), source: 'overflow', route: '/gone', message: 'a wide table on a deleted page' }],
    };

    it('--spec replaces the entries of the selected routes and keeps those of every other route', async () => {
      const cwd = await project({ 'smokejumper/specs/other.md': spec('/other') });
      extraBug = true;
      try {
        expect((await runCli(['baseline'], { cwd })).code).toBe(0);
      } finally {
        extraBug = false;
      }
      expect(await entriesOf(cwd)).toEqual(['a11y /page', 'overflow /other', 'overflow /page']);

      // /page no longer has the wide table: its overflow entry goes, /other's stays
      const r = await runCli(['baseline', '--spec', 'page'], { cwd });
      expect(r.code).toBe(0);
      expect(await entriesOf(cwd)).toEqual(['a11y /page', 'overflow /other']);
      expect(r.stderr).toContain('baseline: wrote 2 findings to ');
      expect(r.stderr).toContain('baseline: kept 1 entry of routes this run did not visit');
    });

    it('a run without --spec also keeps the entries of routes it did not visit, and --prune drops them', async () => {
      const cwd = await project({ 'smokejumper/baseline.json': JSON.stringify(GONE) });
      const merged = await runCli(['baseline'], { cwd });
      expect(merged.code).toBe(0);
      expect(await entriesOf(cwd)).toEqual(['a11y /page', 'overflow /gone']);
      expect(merged.stderr).toContain('baseline: kept 1 entry of routes this run did not visit');

      const pruned = await runCli(['baseline', '--prune'], { cwd });
      expect(pruned.code).toBe(0);
      expect(await entriesOf(cwd)).toEqual(['a11y /page']);
      expect(pruned.stderr).toContain('baseline: wrote 1 finding to ');
      expect(pruned.stderr).toContain('baseline: pruned 1 entry of routes this run did not visit');
      expect(pruned.stderr).not.toContain('kept');
    });

    it('--prune with --spec exits 2 and leaves the file alone, since a narrowed run has not seen every route', async () => {
      const cwd = await project({ 'smokejumper/baseline.json': JSON.stringify(GONE) });
      const before = await readFile(baselineFile(cwd), 'utf8');
      const r = await runCli(['baseline', '--prune', '--spec', 'page'], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toBe('error: --prune needs a complete run: leave out --spec\n');
      expect(await readFile(baselineFile(cwd), 'utf8')).toBe(before);
    });

    // maxMinutes must be positive, and 1e-300 minutes is added to the clock as nothing at all: the deadline is the
    // moment the run starts, so every page pass is skipped for the time budget, however fast the machine is.
    const noTime = (): string => `export default { baseURL: '${server.url}', viewports: [375], budget: { maxMinutes: 1e-300 } };\n`;

    it('a run that did not complete exits 3 and never rewrites the file', async () => {
      const cwd = await project({ 'smokejumper.config.ts': noTime(), 'smokejumper/baseline.json': JSON.stringify(GONE) });
      const before = await readFile(baselineFile(cwd), 'utf8');
      const r = await runCli(['baseline', '--prune'], { cwd });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain('error: baseline not written: the run did not complete (1 page pass skipped for the time budget)');
      expect(await readFile(baselineFile(cwd), 'utf8')).toBe(before);
      // the report of the incomplete run is still written, so the user can see why
      expect((await latestRun(cwd)).report.pages).toMatchObject([{ route: '/page', skipped: 'time' }]);
    });

    it('a run that did not complete creates no baseline file when there was none', async () => {
      const cwd = await project({ 'smokejumper.config.ts': noTime() });
      const r = await runCli(['baseline'], { cwd });
      expect(r.code).toBe(3);
      await expect(readFile(baselineFile(cwd), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    });

    // Final review A1, A6, A9: a page that never loaded must not become a permanent PASS through the baseline.
    it('a run with a gating page finding (a spec page sent to the login page) exits 3, writes no baseline and names the route', async () => {
      const cwd = await project({
        'smokejumper/specs/members.md': spec('/members'),
        'smokejumper/baseline.json': JSON.stringify(GONE),
      });
      const before = await readFile(baselineFile(cwd), 'utf8');
      const r = await runCli(['baseline'], { cwd });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain('error: baseline not written: the run did not complete (a page did not load or was sent elsewhere: /members');
      expect(r.stderr).toContain('The baseline file was not changed.');
      expect(await readFile(baselineFile(cwd), 'utf8')).toBe(before);
    });

    it('a stale baseline entry for a page that never loaded does not hide it: the run exits 1', async () => {
      const cwd = await project({ 'smokejumper/specs/members.md': spec('/members') });
      expect((await runCli(['run'], { cwd })).code).toBe(1);
      const first = (await latestRun(cwd)).report.findings.find((f: { source: string }) => f.source === 'page');
      const fingerprint: string = first.fingerprint;
      expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
      const stale = { version: 1, createdAt: '2026-12-01T00:00:00.000Z', entries: [{ fingerprint, source: 'page', route: '/members', message: 'old' }] };
      await writeFile(baselineFile(cwd), JSON.stringify(stale));
      const r = await runCli(['run'], { cwd });
      expect(r.code).toBe(1);
      const { report } = await latestRun(cwd);
      expect(report.findings.filter((f: { source: string }) => f.source === 'page').map((f: { status: string; gating: boolean }) => [f.status, f.gating])).toEqual([['new', true]]);
    });

    it('a baseline file that is not a baseline stops the run with exit 2 instead of being overwritten', async () => {
      const cwd = await project({ 'smokejumper/baseline.json': '{"version":9}' });
      const r = await runCli(['baseline'], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('is not a smokejumper baseline');
      expect(await readFile(baselineFile(cwd), 'utf8')).toBe('{"version":9}');
    });
  });

  describe('--base-url and --dev-server', () => {
    it('--base-url records the findings of that URL, where the config baseURL does not answer', async () => {
      const dead = await startServer();
      const deadUrl = dead.url;
      await dead.close();
      const cwd = await tempProject({ 'smokejumper.config.ts': config(deadUrl), 'smokejumper/specs/page.md': spec('/page') }, { linkCli: true });
      const without = await runCli(['baseline'], { cwd });
      expect(without.code).toBe(2);
      expect(without.stderr).toContain(`cannot reach ${deadUrl}`);

      const r = await runCli(['baseline', '--base-url', server.url], { cwd });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('baseline: wrote 1 finding to ');
      expect((await latestRun(cwd)).report.run.baseURL).toBe(server.url);
    });

    it('--base-url that is not an http(s) URL exits 2', async () => {
      const r = await runCli(['baseline', '--base-url', 'ftp://example.com'], { cwd: await project() });
      expect(r.code).toBe(2);
      expect(r.stderr).toBe('error: --base-url "ftp://example.com" is not an http(s) URL\n');
    });

    it('--dev-server marks the run as a dev server run, and a run without it is not', async () => {
      const cwd = await project();
      expect((await runCli(['baseline'], { cwd })).code).toBe(0);
      expect((await latestRun(cwd)).report.run.devServer).toBe(false);
      expect((await runCli(['baseline', '--dev-server'], { cwd })).code).toBe(0);
      expect((await latestRun(cwd)).report.run.devServer).toBe(true);
    });

    it('--dev-server applies to --crawl too, and --base-url does not (the crawl URL is the base)', async () => {
      const cwd = await tempProject();
      expect((await runCli(['baseline', '--crawl', `${server.url}/other`, '--dev-server'], { cwd })).code).toBe(0);
      expect((await latestRun(cwd)).report.run.devServer).toBe(true);
      const r = await runCli(['baseline', '--crawl', `${server.url}/other`, '--base-url', server.url], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toBe('error: --base-url does not apply with --crawl: the crawl URL is the base\n');
    });
  });

  it('--crawl <url> records what a crawl finds, without a config', async () => {
    const cwd = await tempProject();
    const r = await runCli(['baseline', '--crawl', `${server.url}/other`], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('baseline: wrote 1 finding');
    const file = JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8'));
    expect(file.entries.map((e: { source: string; route: string }) => `${e.source} ${e.route}`)).toEqual(['overflow /other']);
    const crawl = await runCli(['crawl', `${server.url}/other`, '--viewports', '375'], { cwd });
    expect(crawl.code).toBe(0);
    expect((await latestRun(cwd)).report.summary).toMatchObject({ baseline: 1, new: 0, gating: 0 });
    const fresh = await runCli(['crawl', `${server.url}/other`, '--viewports', '375'], { cwd: await tempProject() });
    expect(fresh.code).toBe(1);
  });

  describe('--crawl of a URL that is not the config baseURL (narrows D152)', () => {
    // the same server under another host name: another origin, so a crawl of it is foreign to this project
    const foreignProject = () => tempProject({ 'smokejumper.config.ts': config(server.url.replace('127.0.0.1', 'localhost')), 'smokejumper/specs/page.md': spec('/page') }, { linkCli: true });

    it('exits 2 without a browser run and leaves the baseline file alone, naming both origins and --project', async () => {
      const existing = '{\n  "version": 1,\n  "entries": []\n}\n';
      const cwd = await foreignProject();
      await writeFile(join(cwd, 'smokejumper', 'baseline.json'), existing);
      const r = await runCli(['baseline', '--crawl', `${server.url}/page`], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(
        `error: baseline --crawl ${server.url} would record another site's findings in smokejumper/baseline.json: the config's baseURL is ${server.url.replace('127.0.0.1', 'localhost')}. Pass --project to record them anyway\n`,
      );
      expect(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8')).toBe(existing);
      // no run directory: nothing was measured
      await expect(latestRun(cwd)).rejects.toThrow();
    });

    it('with --project it applies the project and records the findings (positive control)', async () => {
      const cwd = await foreignProject();
      const r = await runCli(['baseline', '--crawl', `${server.url}/page`, '--project'], { cwd });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('baseline: wrote 1 finding');
      expect(r.stderr).not.toContain('running anonymously');
      const file = JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8'));
      expect(file.entries.map((e: { source: string; route: string }) => `${e.source} ${e.route}`)).toEqual(['a11y /page']);
    });

    it('a crawl of the config baseURL itself still records without --project', async () => {
      const cwd = await project();
      const r = await runCli(['baseline', '--crawl', `${server.url}/page`], { cwd });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('baseline: wrote 1 finding');
    });
  });

  describe('--crawl honours crawl.auth from the config (D322)', () => {
    let gated: TestServer;
    beforeAll(async () => {
      // every page needs the `sid=1` cookie; the others are sent to /login
      const behindLogin = (body: string): RouteHandler => (req, res) =>
        /(^|;\s*)sid=1(;|$)/.test(req.headers.cookie ?? '') ? respond.html(page(body))(req, res) : respond.redirect('/login')(req, res);
      gated = await startServer({
        routes: { '/': behindLogin('<a href="/inside">inside</a>'), '/inside': behindLogin(UNLABELLED), '/login': respond.html(page('<h1>Sign in</h1>')) },
      });
    });
    afterAll(() => gated.close());

    const signedIn = (crawlAuth: boolean) =>
      tempProject(
        {
          'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${gated.url}', viewports: [375], auth: { user: { storageState: 'auth/user.json' } }${crawlAuth ? ", crawl: { auth: 'user' }" : ''} });\n`,
          'auth/user.json': `${JSON.stringify({ cookies: [{ name: 'sid', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`,
        },
        { linkCli: true },
      );
    const recorded = async (cwd: string) =>
      (JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8')).entries as { source: string; route: string }[]).map((e) => `${e.source} ${e.route}`);
    const LOGIN_REDIRECT =
      'Page was redirected to the login page (/login) and not checked there: the page needs a sign-in the run does not have (give the spec an auth state, or refresh the saved one if it expired)';
    const pageMessages = (report: { findings: { source: string; message: string }[] }) => report.findings.filter((f) => f.source === 'page').map((f) => f.message);

    it('records what the signed-in pages hold and finds no redirected-to-login', async () => {
      const cwd = await signedIn(true);
      const r = await runCli(['baseline', '--crawl', `${gated.url}/`], { cwd });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('crawling signed in as "user"');
      expect(await recorded(cwd)).toEqual(['a11y /inside']);
      const { report } = await latestRun(cwd);
      expect(report.run.crawlAuth).toBe('user');
      expect(pageMessages(report)).toEqual([]);
    });

    it('without crawl.auth the crawl is sent to the login page and no baseline is written (positive control)', async () => {
      const cwd = await signedIn(false);
      const r = await runCli(['baseline', '--crawl', `${gated.url}/`], { cwd });
      expect(r.code).toBe(3);
      expect(r.stderr).toContain('error: baseline not written: the run did not complete (a page did not load or was sent elsewhere: /)');
      await expect(readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8')).rejects.toThrow();
      const { report } = await latestRun(cwd);
      expect('crawlAuth' in report.run).toBe(false);
      expect(pageMessages(report)).toEqual([LOGIN_REDIRECT]);
    });
  });

  it('never records a suppressed finding', async () => {
    const cwd = await project({
      'smokejumper/specs/page.md': spec('/page', 'checks:\n  a11y:\n    ignore:\n      - pattern: label\n        reason: known\n'),
    });
    const r = await runCli(['baseline'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('baseline: wrote 0 finding');
    expect(JSON.parse(await readFile(join(cwd, 'smokejumper', 'baseline.json'), 'utf8')).entries).toEqual([]);
  });

  it('exits 2 without a config (naming smokejumper init) and when the site is unreachable', async () => {
    const none = await runCli(['baseline'], { cwd: await tempProject() });
    expect(none.code).toBe(2);
    expect(none.stderr).toContain('smokejumper init');
    const dead = await startServer();
    const url = dead.url;
    await dead.close();
    const r = await runCli(['baseline', '--crawl', url], { cwd: await tempProject() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`cannot reach ${url}`);
  });
});
