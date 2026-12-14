import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSpecs } from '@smokejumper/spec';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

const home = (links: string): string =>
  `<!doctype html><html lang="en"><head><title>Home | Shop</title></head><body><main><h1>Home</h1>${links}</main></body></html>`;

const SECRET = 'SECRET123';

/** The ids of the drafted specs, sorted (`plan` writes them to specs.yaml in the order it crawled). */
const specIdsOf = async (cwd: string): Promise<string[]> => (await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd)).specs.map((s) => s.id).sort();

describe('plan --all honours crawl.exclude for a link written with a trailing slash (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(home('<a href="/admin/">Admin</a> <a href="/reports/q1/">Reports</a> <a href="/ok/">Ok</a>')),
        '/admin/': respond.html(page('<p>Admin</p>')),
        '/reports/q1/': respond.html(page('<p>Q1</p>')),
        '/ok/': respond.html(page('<p>Ok</p>')),
      },
    });
  });
  afterEach(async () => {
    await site.close();
  });

  const project = (exclude: string[]) =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], crawl: { exclude: ${JSON.stringify(exclude)} } });\n`,
      },
      { linkCli: true },
    );
  // the pages asked for, once each (the reachability probe asks for `/` as well as the crawl)
  const pagesRequested = () => [...new Set(site.requests.filter((q) => q.method === 'GET' && !q.url.includes('favicon')).map((q) => q.url))].sort();

  it('never requests /admin/ for the glob /admin, nor /reports/q1/ for /reports/*, and still plans the other page', async () => {
    const cwd = await project(['/admin', '/reports/*']);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain('warning');
    expect(pagesRequested()).toEqual(['/', '/ok/']);
    expect(await specIdsOf(cwd)).toEqual(['index', 'ok']);
  });

  it('without the excludes the same links are requested and drafted (positive control)', async () => {
    const cwd = await project([]);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(pagesRequested()).toEqual(['/', '/admin/', '/ok/', '/reports/q1/']);
    expect(await specIdsOf(cwd)).toEqual(['admin', 'index', 'ok', 'reports-q1']);
  });
});

describe('plan does not draft a page that a redirect lands on an excluded path, nor visit an excluded route (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(home('<a href="/account/remove/">Remove</a> <a href="/ok/">Ok</a>')),
        '/account/remove/': respond.redirect('/account/delete/'),
        '/account/delete/': respond.html(page('<p>Deletes the account on GET</p>')),
        '/ok/': respond.html(page('<p>Ok</p>')),
        '/admin/': respond.html(page('<p>Admin</p>')),
      },
    });
  });
  afterEach(async () => {
    await site.close();
  });

  const project = (baseURL: string) =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${baseURL}', viewports: [1440], crawl: { exclude: ['/account/delete', '/admin'] } });\n`,
      },
      { linkCli: true },
    );
  const specsOf = async (cwd: string) => (await readdir(join(cwd, 'smokejumper', 'specs')).catch(() => [])).sort();
  const pagesRequested = () => [...new Set(site.requests.filter((q) => q.method === 'GET' && !q.url.includes('favicon')).map((q) => q.url))].sort();

  it('plan --all skips a link that redirects onto an excluded path, names it once, and still drafts the others', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: skipped /account/remove/: redirected to the excluded path /account/delete/\n');
    expect(r.stderr.match(/warning: skipped/g)).toHaveLength(1);
    expect(r.stderr).toContain('plan: drafted 2 specs (skeletons)');
    expect(await specIdsOf(cwd)).toEqual(['index', 'ok']); // positive control: the other pages are drafted, the excluded one is not
  });

  it('plan <route> that redirects onto an excluded path is an error and writes no spec', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['plan', '/account/remove/', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: cannot plan /account/remove/: redirected to the excluded path /account/delete/\n');
    expect(await specsOf(cwd)).toEqual([]);
  });

  it('plan <route> that matches crawl.exclude is refused before it is visited, naming the glob', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['plan', '/admin/', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: cannot plan /admin/: it matches the exclude glob /admin (a built-in exclude or crawl.exclude), so it is not visited\n');
    expect(pagesRequested()).toEqual(['/']); // only the reachability probe
    expect(await specsOf(cwd)).toEqual([]);
  });

  it('plan <route> that matches a built-in exclude is refused the same way, naming that glob', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['plan', '/logout', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: cannot plan /logout: it matches the exclude glob **/logout*');
    expect(pagesRequested()).toEqual(['/']);
  });

  it('plan --all whose start path is excluded is refused before it is visited', async () => {
    const cwd = await project(`${site.url}/admin`);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: cannot plan /admin/: it matches the exclude glob /admin (a built-in exclude or crawl.exclude), so it is not visited\n');
    expect(pagesRequested()).toEqual(['/admin']); // only the reachability probe
  });

  it('a route that is not excluded is planned (positive control for the refusals above)', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['plan', '/ok/', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(await specIdsOf(cwd)).toEqual(['ok']);
  });
});

describe('plan prints no credential from a path parameter either (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(home('<a href="/ok/">Ok</a>')),
        '/seen;jsessionid=SECRET123': respond.html(page('<p>Seen</p>')),
      },
    });
  });
  afterEach(async () => {
    await site.close();
  });

  const project = (baseURL: string) =>
    tempProject({ 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${baseURL}', viewports: [1440] });\n` }, { linkCli: true });

  it('plan <route> that fails names the path with the parameter redacted', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['plan', '/missing;jsessionid=SECRET123', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: cannot plan /missing;jsessionid=REDACTED: status 404\n');
    expect(r.stderr).not.toContain(SECRET);
  });

  it('plan <route> that is drafted lists the route with the parameter redacted', async () => {
    const cwd = await project(site.url);
    const r = await runCli(['plan', '/seen;jsessionid=SECRET123', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    // the id is a slug of the route, so it is made from the redacted route
    expect(r.stderr).toContain('\n  seen-jsessionid-redacted in smokejumper/specs/specs.yaml  /seen;jsessionid=REDACTED\n');
    expect(r.stderr).not.toMatch(/secret123/i);
    expect(await readdir(join(cwd, 'smokejumper', 'specs'))).toEqual(['specs.yaml']);
    expect(await readFile(join(cwd, 'smokejumper', 'specs', 'specs.yaml'), 'utf8')).toMatch(/^seen-jsessionid-redacted:$/m);
  });
});

describe('plan prints no credential from a link or a page address (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(home(`<a href="/ok/">Ok</a> <a href="/boom/?token=${SECRET}">Boom</a> <a href="/gone/?access_token=${SECRET}">Gone</a>`)),
        '/ok/': respond.html(page('<p>Ok</p>')),
        // answers nothing and drops the connection: the browser error names the full address, query included
        '/boom/': (req) => {
          req.socket.destroy();
        },
        '/gone/': respond.status(404),
      },
    });
  });
  afterEach(async () => {
    await site.close();
  });

  const project = () =>
    tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440] });\n` },
      { linkCli: true },
    );

  it('plan --all names a skipped link and a browser error without the token', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    // positive controls: both skip lines exist, and the browser error is the one that quotes the address
    expect(r.stderr).toContain('warning: skipped /gone/?access_token=REDACTED: status 404\n');
    expect(r.stderr).toMatch(/warning: skipped \/boom\/\?token=REDACTED: page\.goto: net::ERR_\w+ at http:\/\/127\.0\.0\.1:\d+\/boom\/\?token=REDACTED\n/);
    expect(r.stderr).not.toContain(SECRET);
    expect(r.stdout).not.toContain(SECRET);
  });

  it('plan <route> that fails prints the error without the token', async () => {
    const cwd = await project();
    const r = await runCli(['plan', `/boom/?token=${SECRET}`, '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/error: cannot plan \/boom\/: page\.goto: net::ERR_\w+ at http:\/\/127\.0\.0\.1:\d+\/boom\/\?token=REDACTED\n/);
    expect(r.stderr).not.toContain(SECRET);
  });
});
