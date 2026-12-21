import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSpecs, resolveSpecUrl } from '@smokejumper/spec';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

const home = (links: string): string =>
  `<!doctype html><html lang="en"><head><title>Home | Shop</title></head><body><main><h1>Home</h1>${links}</main></body></html>`;
const about = respond.html(page('<p>About us</p>'));

describe('plan keeps the trailing slash a page is served at (D229)', () => {
  // a static host that serves /about/ and answers 404 for /about, with no redirect (astro preview, trailingSlash: 'always')
  let slashOnly: TestServer;
  // a host that redirects /about to /about/
  let redirecting: TestServer;
  // an app that links the page in both forms, and only one of them is served
  let bothForms: TestServer;
  beforeAll(async () => {
    slashOnly = await startServer({
      routes: {
        '/': respond.html(home('<a href="/about/">About</a> <a href="/gone/">Gone</a> <a href="/data.json">Data</a>')),
        '/about/': about,
        '/data.json': respond.json(200, { ok: true }),
      },
    });
    redirecting = await startServer({
      routes: {
        '/': respond.html(home('<a href="/about">About</a> <a href="/about/">About again</a>')),
        '/about': respond.redirect('/about/', 301),
        '/about/': about,
      },
    });
    bothForms = await startServer({
      routes: {
        '/': respond.html(home('<a href="/about">About</a> <a href="/about/">About</a>')),
        '/about/': about,
      },
    });
  });
  afterAll(async () => {
    await slashOnly.close();
    await redirecting.close();
    await bothForms.close();
  });

  const project = (site: TestServer, files: Record<string, string> = {}) =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440] });\n`,
        ...files,
      },
      { linkCli: true },
    );
  const specsDir = (cwd: string) => join(cwd, 'smokejumper', 'specs');
  const specsOf = async (cwd: string) => (await readdir(specsDir(cwd)).catch(() => [])).sort();
  const draftsOf = async (cwd: string) => {
    const loaded = await loadSpecs(specsDir(cwd), cwd);
    expect(loaded.errors).toEqual([]);
    return loaded.specs;
  };

  it('plan --all drafts a page that is served only with its trailing slash, with that route', async () => {
    const cwd = await project(slashOnly);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(await specsOf(cwd)).toEqual(['specs.yaml']);
    expect((await draftsOf(cwd)).map((s) => [s.id, s.frontmatter.route])).toEqual([
      ['index', '/'],
      ['about', '/about/'],
    ]);
    expect(r.stderr).toContain('plan: drafted 2 specs (skeletons)');
    expect(r.stderr).toContain('about in smokejumper/specs/specs.yaml  /about/\n');
  });

  it('plan /about/ drafts the page it was given, and prints no error', async () => {
    const cwd = await project(slashOnly);
    const r = await runCli(['plan', '/about/', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain('error:');
    expect((await draftsOf(cwd)).map((s) => [s.id, s.frontmatter.route])).toEqual([['about', '/about/']]);
  });

  it('a draft of the page runs where it was drafted: the approved spec loads /about/, never /about', async () => {
    const cwd = await project(slashOnly);
    expect((await runCli(['plan', '/about/', '--no-model'], { cwd })).code).toBe(0);
    const file = join(specsDir(cwd), 'specs.yaml');
    const draft = await readFile(file, 'utf8');
    // the entry's own line: the legend at the top of the file explains `status: draft` in a comment too (D351)
    expect(draft).toMatch(/^\s+status: draft/m);
    await writeFile(file, draft.replace(/^(\s+)status: draft/m, '$1status: approved'));
    const spec = (await draftsOf(cwd))[0]!;
    // the target the run resolves, as run.ts does it (positive control for the request log below)
    expect(resolveSpecUrl(slashOnly.url, spec.frontmatter.url ?? spec.frontmatter.route)).toBe(`${slashOnly.url}/about/`);
    slashOnly.requests.length = 0;
    const r = await runCli(['run'], { cwd });
    expect(r.code).toBe(0);
    const pages = slashOnly.requests.filter((q) => q.method === 'GET' && !q.url.includes('favicon')).map((q) => q.url);
    expect(pages).toContain('/about/');
    expect(pages).not.toContain('/about');
  });

  it('plan --all names a linked page that answers 404, and still drafts the others', async () => {
    const cwd = await project(slashOnly);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: skipped /gone/: status 404\n');
    expect(await specsOf(cwd)).toEqual(['specs.yaml']);
    expect((await draftsOf(cwd)).map((s) => s.id)).toEqual(['index', 'about']);
  });

  it('plan --all says nothing of a linked file that is not a page (a 200 JSON link), never a warning for it', async () => {
    const cwd = await project(slashOnly);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.stderr).toContain('warning: skipped /gone/'); // positive control: the skip warning exists
    expect(r.stderr).not.toContain('data.json');
  });

  // measured (D230): the browser has no PDF viewer, so a PDF or an attachment is a download, not a page. `goto` throws
  // `Download is starting`, so the link is named as skipped with that text; only a 2xx or 3xx non-HTML answer that is
  // shown inline (a JSON link, above) is silent.
  it('plan --all names a link to a PDF and to an attachment as skipped, with the browser text, and still drafts the pages', async () => {
    const files = await startServer({
      routes: {
        '/': respond.html(home('<a href="/brochure.pdf">PDF</a> <a href="/data.zip">Zip</a> <a href="/about/">About</a>')),
        '/about/': about,
        '/brochure.pdf': respond.text(200, '%PDF-1.4 fake', 'application/pdf'),
        '/data.zip': (_req, res) => {
          res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="data.zip"' });
          res.end('PK');
        },
      },
    });
    try {
      const cwd = await project(files);
      const r = await runCli(['plan', '--all', '--no-model'], { cwd });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('warning: skipped /brochure.pdf: page.goto: Download is starting\n');
      expect(r.stderr).toContain('warning: skipped /data.zip: page.goto: Download is starting\n');
      expect(await specsOf(cwd)).toEqual(['specs.yaml']);
      expect((await draftsOf(cwd)).map((s) => s.id)).toEqual(['index', 'about']);
    } finally {
      await files.close();
    }
  });

  it('a server that redirects /about to /about/ gives one draft, not two, and no warning', async () => {
    const cwd = await project(redirecting);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(await specsOf(cwd)).toEqual(['specs.yaml']);
    expect((await draftsOf(cwd)).map((s) => [s.id, s.frontmatter.route])).toEqual([
      ['index', '/'],
      ['about', '/about/'],
    ]);
    expect(r.stderr).toContain('plan: drafted 2 specs (skeletons)');
    expect(r.stderr).not.toContain('warning');
  });

  it('plan /about on a server that redirects it to /about/ drafts the route it lands on', async () => {
    const cwd = await project(redirecting);
    const r = await runCli(['plan', '/about', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect((await draftsOf(cwd)).map((s) => [s.id, s.frontmatter.route])).toEqual([['about', '/about/']]);
  });

  it('a page linked in both forms, of which only the slash form is served, is drafted without a warning', async () => {
    const cwd = await project(bothForms);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect((await draftsOf(cwd)).map((s) => [s.id, s.frontmatter.route])).toEqual([
      ['index', '/'],
      ['about', '/about/'],
    ]);
    expect(r.stderr).not.toContain('warning');
  });

  it('an existing spec for /about covers the page served at /about/', async () => {
    const existing = '---\nroute: /about\npurpose: Hand written.\nstatus: approved\n---\n\nKeep me.\n';
    const cwd = await project(slashOnly, { 'smokejumper/specs/about.md': existing });
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(await specsOf(cwd)).toEqual(['about.md', 'specs.yaml']);
    expect((await draftsOf(cwd)).map((s) => s.id)).toEqual(['about', 'index']);
    expect(await readFile(join(specsDir(cwd), 'about.md'), 'utf8')).toBe(existing);
    expect(r.stderr).toContain('plan: drafted 1 spec (skeletons), skipped 1 that already have a spec');
  });
});
