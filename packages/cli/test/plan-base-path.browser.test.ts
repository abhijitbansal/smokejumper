import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSpecs, resolveSpecUrl } from '@smokejumper/spec';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

const home = (links: string): string =>
  `<!doctype html><html lang="en"><head><title>Home | Shop</title></head><body><main><h1>Home</h1>${links}</main></body></html>`;

/**
 * An app served under /app/ (a static host with a base path, trailing slashes kept). The root and the pages beside /app
 * answer 200 too, so a crawl that leaves the base path would read and draft them: the request log and the specs show it.
 */
const appUnderBasePath = (): Promise<TestServer> =>
  startServer({
    routes: {
      '/': respond.html(home('<a href="/app/">App</a>')),
      '/app/': respond.html(home('<a href="/app/about/">About</a> <a href="/other/">Other</a> <a href="/apple/">Apple</a> <a href="/">Root</a>')),
      '/app/about/': respond.html(page('<p>About us</p>')),
      '/other/': respond.html(page('<p>Another app</p>')),
      '/apple/': respond.html(page('<p>Shares the letters of /app</p>')),
    },
  });

describe('plan under a baseURL that has a path (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await appUnderBasePath();
  });
  afterEach(async () => {
    await site.close();
  });

  const project = (files: Record<string, string> = {}) =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}/app', viewports: [1440] });\n`,
        ...files,
      },
      { linkCli: true },
    );
  const specsDir = (cwd: string) => join(cwd, 'smokejumper', 'specs');
  const specsOf = async (cwd: string) => (await readdir(specsDir(cwd)).catch(() => [])).sort();
  const idsOf = async (cwd: string) => (await loadSpecs(specsDir(cwd), cwd)).specs.map((s) => s.id);
  const draftsOf = async (cwd: string) => {
    const loaded = await loadSpecs(specsDir(cwd), cwd);
    expect(loaded.errors).toEqual([]);
    return loaded.specs.map((s) => ({ route: s.frontmatter.route, url: s.frontmatter.url }));
  };
  // the pages asked for, once each. The reachability probe asks for the base URL as it is written (`/app`).
  const pagesRequested = () => [...new Set(site.requests.filter((q) => q.method === 'GET' && !q.url.includes('favicon')).map((q) => q.url))].sort();

  it('plan --all starts the crawl at the base path and never leaves it', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('plan: drafted 2 specs (skeletons)');
    // `/`, `/other/` and `/apple/` (which only shares the letters of /app) are never asked for
    expect(pagesRequested()).toEqual(['/app', '/app/', '/app/about/']);
    expect(await specsOf(cwd)).toEqual(['specs.yaml']);
    expect(await idsOf(cwd)).toEqual(['app', 'app-about']);
  });

  it('plan --all drafts each page with the route as the browser sees it and a url relative to the base path', async () => {
    const cwd = await project();
    expect((await runCli(['plan', '--all', '--no-model'], { cwd })).code).toBe(0);
    expect(await draftsOf(cwd)).toEqual([
      { route: '/app/', url: '/' },
      { route: '/app/about/', url: '/about/' },
    ]);
  });

  it.each([
    ['a route relative to the base path', () => '/about/'],
    ['a route that carries the base path', () => '/app/about/'],
    ['a full URL', () => `${site.url}/app/about/`],
  ])('plan visits http://host/app/about/ and drafts one spec for it, given %s', async (_name, arg) => {
    const cwd = await project();
    const r = await runCli(['plan', arg(), '--no-model'], { cwd });
    expect(r.stderr).not.toContain('error:');
    expect(r.code).toBe(0);
    expect(pagesRequested()).toEqual(['/app', '/app/about/']);
    expect(await draftsOf(cwd)).toEqual([{ route: '/app/about/', url: '/about/' }]);
  });

  it('an approved draft runs the page where it was drafted, never under /app/app/', async () => {
    const cwd = await project();
    expect((await runCli(['plan', '--all', '--no-model'], { cwd })).code).toBe(0);
    const file = join(specsDir(cwd), 'specs.yaml');
    const drafted = await readFile(file, 'utf8');
    // the entries' own lines: the legend at the top of the file explains `status: draft` in a comment too (D351)
    expect(drafted.match(/^\s+status: draft/gm)).toHaveLength(2);
    await writeFile(file, drafted.replace(/^(\s+)status: draft/gm, '$1status: approved'));
    // the target the run resolves, as run.ts does it (positive control for the request log below)
    const loaded = await loadSpecs(specsDir(cwd), cwd);
    expect(loaded.specs.map((s) => resolveSpecUrl(`${site.url}/app`, s.frontmatter.url ?? s.frontmatter.route)).sort()).toEqual([
      `${site.url}/app/`,
      `${site.url}/app/about/`,
    ]);
    site.requests.length = 0;
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.stderr).not.toContain('warning');
    expect(r.code).toBe(0);
    expect(pagesRequested()).toEqual(['/app', '/app/', '/app/about/']); // `/app` is the reachability probe, as for plan
  });

  it('a hand-written spec for /about (which runs at /app/about/) covers the page, and a second plan --all drafts nothing', async () => {
    const existing = '---\nroute: /about\npurpose: Hand written.\nstatus: approved\n---\n\nKeep me.\n';
    const cwd = await project({ 'smokejumper/specs/about.md': existing });
    const first = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(first.code).toBe(0);
    expect(first.stderr).toContain('plan: drafted 1 spec (skeletons), skipped 1 that already have a spec');
    expect(await specsOf(cwd)).toEqual(['about.md', 'specs.yaml']);
    expect(await idsOf(cwd)).toEqual(['about', 'app']);
    expect(await readFile(join(specsDir(cwd), 'about.md'), 'utf8')).toBe(existing);
    const second = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(second.code).toBe(0);
    expect(second.stderr).toContain('plan: drafted 0 specs, skipped 2 that already have a spec');
    expect(await specsOf(cwd)).toEqual(['about.md', 'specs.yaml']);
    expect(await idsOf(cwd)).toEqual(['about', 'app']);
  });
});

describe('plan and a page outside the base path (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({
      routes: {
        '/app/': respond.html(home('<a href="/app/leave/">Leave</a>')),
        '/app/leave/': respond.redirect('/other/'),
        '/other/': respond.html(page('<p>Another app</p>')),
      },
    });
  });
  afterEach(async () => {
    await site.close();
  });

  const project = () =>
    tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}/app', viewports: [1440] });\n` },
      { linkCli: true },
    );

  it('plan --all names a linked page that redirects out of the base path and drafts only the pages under it', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: skipped /app/leave/: redirected outside the base path /app\n');
    expect(r.stderr).toContain('plan: drafted 1 spec (skeletons)');
    expect(await readdir(join(cwd, 'smokejumper', 'specs'))).toEqual(['specs.yaml']);
    expect((await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd)).specs.map((s) => s.id)).toEqual(['app']);
  });

  it('plan <full URL outside the base path> is an error and requests nothing but the reachability probe', async () => {
    const cwd = await project();
    const r = await runCli(['plan', `${site.url}/other/`, '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: ${site.url}/other/ is outside the base path /app of ${site.url}/app\n`);
    expect(site.requests.map((q) => q.url)).toEqual(['/app']);
  });

  it('plan <route> that redirects out of the base path is an error and writes no spec', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '/leave/', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('error: cannot plan /app/leave/: redirected outside the base path /app\n');
    await expect(readdir(join(cwd, 'smokejumper', 'specs'))).rejects.toThrow(/ENOENT/);
  });
});

describe('plan reads a typed route as a path, or a URL, as before (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({ routes: { '/app': respond.html(home('<a href="/app/about/">About</a>')), '/app/about/': respond.html(page('<p>About us</p>')) } });
  });
  afterEach(async () => {
    await site.close();
  });

  const project = () =>
    tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}/app', viewports: [1440] });\n` },
      { linkCli: true },
    );
  const requested = () => site.requests.filter((q) => !q.url.includes('favicon')).map((q) => q.url);

  it('a route that is the base path with a query is that page with the query, not a page under the base path', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '/app?tab=1', '--no-model'], { cwd });
    expect(r.stderr).not.toContain('error:');
    expect(r.code).toBe(0);
    expect(requested()).toContain('/app?tab=1');
    expect(requested()).not.toContain('/app/app?tab=1');
    expect((await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd)).specs.map((s) => ({ route: s.frontmatter.route, url: s.frontmatter.url }))).toEqual([
      { route: '/app', url: '/' },
    ]);
  });

  // the second column is the value as the error prints it: `redactTyped` reads `mailto:a@` as user info (D228 (1), a known cost)
  it.each([
    ['javascript:alert(1)', 'javascript:alert(1)'],
    ['mailto:a@b.example', 'REDACTED@b.example'],
    ['data:text/html,x', 'data:text/html,x'],
    ['ftp://files.example/x', 'ftp://files.example/x'],
  ])('a typed %s is refused as another origin and requests nothing', async (typed, printed) => {
    const cwd = await project();
    const r = await runCli(['plan', typed, '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: ${printed} is on another origin than ${site.url}/app\n`);
    expect(requested()).toEqual(['/app']); // only the reachability probe
  });

  it('a route that starts with a slash is a path under the base path (control for the refusals above)', async () => {
    const cwd = await project();
    const r = await runCli(['plan', '/about/', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(requested()).toContain('/app/about/');
  });
});

describe('plan with no path in baseURL (control for D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(home('<a href="/about/">About</a>')),
        '/about/': respond.html(page('<p>About us</p>')),
      },
    });
  });
  afterEach(async () => {
    await site.close();
  });

  it('drafts routes with no url key, as before', async () => {
    const cwd = await tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440] });\n` },
      { linkCli: true },
    );
    expect((await runCli(['plan', '--all', '--no-model'], { cwd })).code).toBe(0);
    const loaded = await loadSpecs(join(cwd, 'smokejumper', 'specs'), cwd);
    expect(loaded.specs.map((s) => ({ route: s.frontmatter.route, url: s.frontmatter.url }))).toEqual([
      { route: '/', url: undefined },
      { route: '/about/', url: undefined },
    ]);
  });
});
