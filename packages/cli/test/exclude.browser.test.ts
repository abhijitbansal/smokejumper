import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

/** `exclude` and `--exclude` (D412): the routes are not visited, the report says so, and nothing reads them as fixed. */
let site: TestServer;

beforeAll(async () => {
  site = await startServer({
    routes: {
      '/': respond.html(page('<a href="/admin">admin</a> <a href="/reports">reports</a>')),
      '/about': respond.html(page('<p>about</p> <a href="/admin/missing">admin page</a>')),
      '/admin': respond.html(page('<p>admin</p> <img src="/admin/gone.png" alt="">', '', 'Admin')),
      '/reports': respond.html(page('<p>reports</p>')),
      '/versioned': (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-app-version': '9.8.7' });
        res.end(page('<p>versioned</p>'));
      },
      '/products/1': respond.html(page('<p>one</p>')),
      '/old': respond.redirect('/admin/landing'),
      '/admin/landing': respond.html(page('<p>landing</p>')),
      '/moves': respond.html(page('<p>moving</p><script>location.replace("/admin/landing")</script>')),
      '/crawl': respond.html(page('<a href="/admin">admin</a> <a href="/reports">reports</a>')),
      '/crawl-old': respond.html(page('<a href="/old">old</a> <img src="/crawl-gone.png" alt="">')),
    },
  });
});
afterAll(() => site.close());
beforeEach(() => {
  site.requests.length = 0;
});

const requested = (): string[] => site.requests.map((q) => q.url);
const config = (more: Record<string, unknown> = {}): string => configYaml({ baseURL: site.url, viewports: [1440], ...more });
const spec = (route: string, more = ''): string => `---\nroute: ${route}\npurpose: p\nstatus: approved\n${more}---\n`;

const project = (more: Record<string, unknown>, specs: Record<string, string>) =>
  tempProject({ 'smokejumper.config.yaml': config(more), ...Object.fromEntries(Object.entries(specs).map(([id, text]) => [`smokejumper/specs/${id}.md`, text])) });

const twoSpecs = { about: spec('/about'), admin: spec('/admin') };

describe('run with exclude', () => {
  it('visits an excluded route without the exclude (positive control)', async () => {
    const cwd = await project({}, twoSpecs);
    await runCli(['run', '--no-model'], { cwd });
    expect(requested()).toContain('/admin');
    expect(requested()).toContain('/admin/missing');
    expect((await latestRun(cwd)).report.run.excluded).toBeUndefined();
  });

  it('does not run or probe a route the config excludes, records it and says so in one line', async () => {
    const cwd = await project({ exclude: ['/admin/**'] }, twoSpecs);
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(requested()).toContain('/about');
    expect(requested().filter((u) => u.startsWith('/admin'))).toEqual([]);
    const { report } = await latestRun(cwd);
    expect(report.run.excluded).toEqual({ patterns: ['/admin/**'], paths: ['/admin'], more: 0 });
    expect(report.pages.map((p: { route: string }) => p.route)).toEqual(['/about']);
    expect(r.stderr).toContain('excluded: 1 route left out by exclude in the config: /admin\n');
  });

  it('adds --exclude to the config, and the flag may be repeated', async () => {
    const cwd = await project({ exclude: ['/admin/**'] }, { ...twoSpecs, reports: spec('/reports'), one: spec('/products/[id]', 'url: /products/1\n') });
    const r = await runCli(['run', '--no-model', '--exclude', '/reports', '--exclude', '/products/[id]'], { cwd });
    expect(r.code).toBe(0);
    expect((await latestRun(cwd)).report.run.excluded).toEqual({ patterns: ['/admin/**', '/reports', '/products/[id]'], paths: ['/admin', '/products/1', '/reports'], more: 0 });
    expect(r.stderr).toContain('excluded: 3 routes left out by exclude in the config and --exclude: /admin, /products/1, /reports\n');
    expect(requested()).not.toContain('/reports');
    expect(requested()).not.toContain('/products/1');
  });

  it('leaves a dynamic route out by the path of its page', async () => {
    const cwd = await project({}, { about: spec('/about'), one: spec('/products/[id]', 'url: /products/1\n') });
    await runCli(['run', '--no-model', '--exclude', '/products/*'], { cwd });
    expect(requested()).not.toContain('/products/1');
    expect(requested()).toContain('/about');
  });

  it('exits 2 and says why when every selected spec is left out', async () => {
    const cwd = await project({ exclude: ['/a*', '/a*/**'] }, twoSpecs);
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: every selected spec is left out by exclude in the config: nothing to run\n');
    expect(requested()).toEqual([]);
  });

  it('keeps an exclude over --spec and says so', async () => {
    const cwd = await project({}, twoSpecs);
    const r = await runCli(['run', '--no-model', '--spec', 'admin', '--exclude', '/admin'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: every selected spec is left out by --exclude: nothing to run (an exclude wins over --spec)\n');
    expect(requested()).toEqual([]);
  });

  it('exits 2 for an --exclude that is no path glob', async () => {
    const cwd = await project({}, twoSpecs);
    const r = await runCli(['run', '--no-model', '--exclude', 'admin'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: --exclude must be a path glob that starts with / or * (got "admin")\n');
  });

  it('does not request the excluded page a spec is redirected to, and leaves that route out', async () => {
    const cwd = await project({ exclude: ['/admin/**'] }, { about: spec('/about'), old: spec('/old') });
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(requested()).toContain('/old');
    expect(requested()).not.toContain('/admin/landing');
    const { report } = await latestRun(cwd);
    expect(report.pages.map((p: { route: string }) => p.route)).toEqual(['/about']);
    expect(report.run.excluded.paths).toEqual(['/old']);
    expect(report.warnings).toContain('route /old redirects to the excluded path /admin/landing; not checked');
  });

  it('asks for no page once the time budget is used up', async () => {
    const cwd = await project({ exclude: ['/admin/**'], budget: { maxMinutes: 1e-300 } }, { old: spec('/old') });
    await runCli(['run', '--no-model'], { cwd });
    expect(requested()).not.toContain('/old');
  });

  it.each([
    ['without exclude', {}],
    ['with exclude', { exclude: ['/nothing'] }],
  ])('writes the partial report when a saved sign-in cannot be read, %s', async (_name, more) => {
    const cwd = await project({ ...more, auth: { user: { storageState: 'auth/none.json' } } }, { about: spec('/about'), reports: spec('/reports', 'auth: user\n') });
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('auth/none.json does not exist');
    expect(r.stderr).toContain('partial report (');
  });

  it('reads the app version from the first page it does load', async () => {
    const cwd = await project({ exclude: ['/admin/**'] }, { 'a-old': spec('/old'), 'b-versioned': spec('/versioned') });
    await runCli(['run', '--no-model'], { cwd });
    expect((await latestRun(cwd)).report.run.app).toMatchObject({ version: '9.8.7' });
  });

  it('leaves no page entry for a page whose script moves it to an excluded path', async () => {
    const cwd = await project({ exclude: ['/admin/**'] }, { about: spec('/about'), moves: spec('/moves') });
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.pages.map((p: { route: string }) => p.route)).toEqual(['/about']);
    expect(report.run.excluded.paths).toEqual(['/moves']);
    expect(report.warnings).toContain('/moves@1440: the page moves to the excluded path /admin/landing; not checked');
  });

  it('runs no flow and keeps no screenshot, judge input or finding of a start page that a script moves to an excluded path', async () => {
    const flows = 'flows:\n  - id: buy\n    steps: [Click Buy]\n    expect: shows a receipt\ninvariants:\n  - Totals add up\n';
    const cwd = await project({ exclude: ['/admin/**'] }, { about: spec('/about'), moves: spec('/moves', flows) });
    const r = await runCli(['run', '--no-model'], { cwd });
    // a flow that ran with no model would be counted as needing one: exit 3
    expect(r.code).toBe(0);
    const { dir, report } = await latestRun(cwd);
    const entries = [...report.pages, ...report.flows, ...report.findings, ...report.judgments, ...(report.judgeInputs ?? [])];
    expect(entries.filter((e: { route?: string; specId?: string }) => e.route === '/moves' || e.specId === 'moves')).toEqual([]);
    const files = (await readdir(dir, { recursive: true })).filter((name) => name.startsWith('screenshots') || name.startsWith('judge'));
    expect(files.filter((name) => name.includes('moves'))).toEqual([]);
    expect(files.some((name) => name.includes('about'))).toBe(true);
  });

  it('exits 2 when every page of the run is redirected to an excluded path', async () => {
    const cwd = await project({ exclude: ['/admin/**'] }, { old: spec('/old') });
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('every selected page redirects to an excluded path, so nothing was checked');
  });
});

describe('crawl with exclude', () => {
  it('does not visit a path of the config or of --exclude, and names them', async () => {
    const cwd = await project({ exclude: ['/admin'] }, {});
    const r = await runCli(['crawl', `${site.url}/crawl`, '--exclude', '/reports'], { cwd });
    expect(r.code).toBe(0);
    expect(requested()).toContain('/crawl');
    expect(requested()).not.toContain('/admin');
    expect(requested()).not.toContain('/reports');
    expect((await latestRun(cwd)).report.run.excluded).toEqual({ patterns: ['/admin', '/reports'], paths: ['/admin', '/reports'], more: 0 });
    expect(r.stderr).toContain('excluded: 2 routes left out by exclude in the config and --exclude: /admin, /reports\n');
  });

  it('stores the number of globs and no glob of the project in a crawl of another site', async () => {
    const cwd = await tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: 'http://127.0.0.1:1', viewports: [1440], exclude: ['/admin', '/secret-area/**'] }) });
    await runCli(['crawl', `${site.url}/crawl`], { cwd });
    const { report } = await latestRun(cwd);
    expect(requested()).not.toContain('/admin');
    expect(report.run.excluded).toEqual({ patterns: [], paths: ['/admin'], more: 0, patternCount: 2 });
    expect(JSON.stringify(report)).not.toContain('secret-area');
  });
});

describe('crawl with exclude, a redirect through another site', () => {
  it('does not request the excluded page that the redirect of a page with a spec leads back to', async () => {
    let back = '';
    const elsewhere = await startServer({ routes: { '/back': (_req, res) => { res.writeHead(302, { location: back }); res.end(); } } });
    const app = await startServer({
      routes: {
        '/': respond.html(page('<a href="/via">via</a>')),
        '/via': respond.redirect(`${elsewhere.url}/back`),
        '/admin/landing': respond.html(page('<p>landing</p>')),
      },
    });
    back = `${app.url}/admin/landing`;
    try {
      const cwd = await tempProject({
        'smokejumper.config.yaml': configYaml({ baseURL: app.url, viewports: [1440], exclude: ['/admin/**'] }),
        'smokejumper/specs/via.md': spec('/via'),
      });
      await runCli(['crawl', app.url], { cwd });
      expect(app.requests.map((q) => q.url)).toContain('/via');
      expect(app.requests.map((q) => q.url)).not.toContain('/admin/landing');
      expect((await latestRun(cwd)).report.run.excluded.paths).toContain('/admin/landing');
    } finally {
      await app.close();
      await elsewhere.close();
    }
  });
});

describe('plan with exclude', () => {
  const drafted = async (cwd: string): Promise<string> => readFile(join(cwd, 'smokejumper', 'specs', 'specs.yaml'), 'utf8');

  it('drafts no excluded page of a crawl and does not request it', async () => {
    const cwd = await project({ exclude: ['/admin'] }, {});
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(await drafted(cwd)).toContain('route: /reports');
    expect(await drafted(cwd)).not.toContain('route: /admin');
    expect(requested()).not.toContain('/admin');
  });

  it('refuses a route that --exclude names, and says which list did', async () => {
    const cwd = await project({}, {});
    const r = await runCli(['plan', '/admin', '--no-model', '--exclude', '/admin'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: cannot plan /admin: it matches the exclude glob /admin (exclude or --exclude), so it is not visited\n');
    expect(requested()).not.toContain('/admin');
  });

  it('does not request the excluded page a route redirects to', async () => {
    const cwd = await project({ exclude: ['/admin/**'] }, {});
    const r = await runCli(['plan', '/old', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('cannot plan /old: redirected to the excluded path /admin/landing');
    expect(requested()).toContain('/old');
    expect(requested()).not.toContain('/admin/landing');
  });
});

describe('after a route is left out', () => {
  it('baseline --prune keeps the entries of the excluded route', async () => {
    const cwd = await project({}, twoSpecs);
    await runCli(['baseline'], { cwd });
    const file = join(cwd, 'smokejumper', 'baseline.json');
    const routesOf = async () => [...new Set((JSON.parse(await readFile(file, 'utf8')).entries as Array<{ route: string }>).map((e) => e.route))].sort();
    expect(await routesOf()).toEqual(['/about', '/admin']);
    const r = await runCli(['baseline', '--prune', '--exclude', '/admin'], { cwd });
    expect(r.code).toBe(0);
    expect(await routesOf()).toEqual(['/about', '/admin']);
  });

  it('baseline --prune keeps the entries of a left-out route that the cut list of the report does not name', async () => {
    const cwd = await project({}, { about: spec('/about') });
    await runCli(['baseline'], { cwd });
    const file = join(cwd, 'smokejumper', 'baseline.json');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { entries: Array<{ route: string; fingerprint: string }> };
    expect(stored.entries.length).toBeGreaterThan(0);
    const ofOld = { ...stored.entries[0], route: '/old', fingerprint: 'f'.repeat(64) };
    await writeFile(file, JSON.stringify({ ...stored, entries: [...stored.entries, ofOld] }));
    // 50 specs left out before the run sort before /old, which is left out during it
    const many = Array.from({ length: 50 }, (_, i) => `b${String(i).padStart(2, '0')}`);
    for (const id of [...many, 'old']) await writeFile(join(cwd, 'smokejumper', 'specs', `${id}.md`), spec(`/${id}`));
    const r = await runCli(['baseline', '--prune', '--exclude', '/b??', '--exclude', '/admin/**'], { cwd });
    expect(r.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.run.excluded).toMatchObject({ more: 1 });
    expect(report.run.excluded.paths).not.toContain('/old');
    const routes = (JSON.parse(await readFile(file, 'utf8')) as { entries: Array<{ route: string }> }).entries.map((e) => e.route);
    expect(routes).toContain('/old');
  });

  it('baseline --crawl --prune keeps the entries of a link that now redirects into a left-out page', async () => {
    const cwd = await project({}, {});
    const first = await runCli(['baseline', '--crawl', `${site.url}/crawl-old`], { cwd });
    expect(first.code).toBe(0);
    const file = join(cwd, 'smokejumper', 'baseline.json');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { entries: Array<{ route: string; fingerprint: string }> };
    expect(stored.entries.length).toBeGreaterThan(0);
    await writeFile(file, JSON.stringify({ ...stored, entries: [...stored.entries, { ...stored.entries[0], route: '/old', fingerprint: 'e'.repeat(64) }] }));
    site.requests.length = 0;
    const r = await runCli(['baseline', '--crawl', `${site.url}/crawl-old`, '--prune', '--exclude', '/admin/**'], { cwd });
    expect(r.code).toBe(0);
    expect(requested()).not.toContain('/admin/landing');
    const routes = (JSON.parse(await readFile(file, 'utf8')) as { entries: Array<{ route: string }> }).entries.map((e) => e.route);
    expect(routes).toContain('/old');
    expect((await latestRun(cwd)).report.run.excluded.paths).toEqual(['/admin/landing', '/old']);
  });

  it('a comparison counts its problems as not checked, never as fixed', async () => {
    const cwd = await project({}, twoSpecs);
    await runCli(['run', '--no-model'], { cwd });
    await runCli(['run', '--no-model', '--exclude', '/admin'], { cwd });
    const r = await runCli(['compare'], { cwd });
    expect(r.stdout).toContain('not checked in this run: 1 finding');
    expect(r.stdout).toContain('fixed: none\n');
  });
});
