import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

const home = (links: string): string =>
  `<!doctype html><html lang="en"><head><title>Home | Shop</title></head><body><main><h1>Home</h1>${links}</main></body></html>`;

const SECRET = 'SECRET123';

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
    expect((await readdir(join(cwd, 'smokejumper', 'specs'))).sort()).toEqual(['index.md', 'ok.md']);
  });

  it('without the excludes the same links are requested and drafted (positive control)', async () => {
    const cwd = await project([]);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(pagesRequested()).toEqual(['/', '/admin/', '/ok/', '/reports/q1/']);
    expect((await readdir(join(cwd, 'smokejumper', 'specs'))).sort()).toEqual(['admin.md', 'index.md', 'ok.md', 'reports-q1.md']);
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
