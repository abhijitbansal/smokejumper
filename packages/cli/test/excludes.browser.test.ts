import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, page, runCli, tempProject } from './helpers';

describe('config crawl.exclude', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/links': respond.html(page('<a href="/auth/end">end session</a> <a href="/gone">gone</a> <a href="/logout">log out</a>')),
        '/auth/end': respond.status(404),
        '/gone': respond.status(404),
        '/logout': respond.status(404),
      },
    });
  });
  afterAll(() => server.close());

  const config = (exclude: string[]) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${server.url}', viewports: [1440], crawl: { exclude: ${JSON.stringify(exclude)} } });\n`;
  const spec = '---\nroute: /links\npurpose: links page\nstatus: approved\n---\n';

  it('run mode never requests a configured excluded link, still checks the others and always skips logout paths', async () => {
    const cwd = await tempProject(
      { 'smokejumper.config.ts': config(['**/auth/end*']), 'smokejumper/specs/links.md': spec },
      { linkCli: true },
    );
    server.requests.length = 0;
    const r = await runCli(['run', '--no-model'], { cwd });
    const requested = server.requests.map((q) => q.url);
    expect(requested).not.toContain('/auth/end');
    expect(requested).not.toContain('/logout');
    expect(requested).toContain('/gone');
    expect(r.code).toBe(1);
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { details: { url: string } }) => new URL(f.details.url).pathname)).toEqual(['/gone']);
    expect(report.warnings).toEqual([]);
  });

  it('without the exclude the same link is requested and reported (positive control)', async () => {
    const cwd = await tempProject(
      { 'smokejumper.config.ts': config([]), 'smokejumper/specs/links.md': spec },
      { linkCli: true },
    );
    await runCli(['run', '--no-model'], { cwd });
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { details: { url: string } }) => new URL(f.details.url).pathname).sort()).toEqual(['/auth/end', '/gone']);
  });
});

describe('config crawl.exclude and a link written with a trailing slash (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({
      routes: {
        '/links': respond.html(page('<a href="/admin/">admin</a> <a href="/drafts/q1/">drafts</a> <a href="/gone/">gone</a>')),
        '/admin/': respond.html(page('<p>admin</p>')),
        '/drafts/q1/': respond.html(page('<p>q1</p>')),
        '/gone/': respond.status(404),
      },
    });
  });
  afterEach(() => site.close());

  const config = (exclude: string[]) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], crawl: { exclude: ${JSON.stringify(exclude)} } });\n`;
  const spec = '---\nroute: /links\npurpose: links page\nstatus: approved\n---\n';
  const requested = () => site.requests.map((q) => q.url);

  it('run mode never probes /admin/ for the glob /admin, nor /drafts/q1/ for /drafts/*, and still probes the others', async () => {
    const cwd = await tempProject(
      { 'smokejumper.config.ts': config(['/admin', '/drafts/*']), 'smokejumper/specs/links.md': spec },
      { linkCli: true },
    );
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(1);
    expect(requested()).toContain('/gone/'); // positive control: the link probe ran
    expect(requested()).not.toContain('/admin/');
    expect(requested()).not.toContain('/drafts/q1/');
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { details: { url: string } }) => new URL(f.details.url).pathname)).toEqual(['/gone/']);
  });

  it('crawl mode never visits /admin/ for the glob /admin, nor /drafts/q1/ for /drafts/*, and still visits the others', async () => {
    const cwd = await tempProject({ 'smokejumper.config.ts': config(['/admin', '/drafts/*']) }, { linkCli: true });
    await runCli(['crawl', `${site.url}/links`, '--viewports', '1440'], { cwd });
    expect(requested()).toContain('/gone/'); // positive control: the crawl reached its links
    expect(requested()).not.toContain('/admin/');
    expect(requested()).not.toContain('/drafts/q1/');
  });

  it('without the excludes the same links are requested (positive control)', async () => {
    const cwd = await tempProject({ 'smokejumper.config.ts': config([]) }, { linkCli: true });
    await runCli(['crawl', `${site.url}/links`, '--viewports', '1440'], { cwd });
    expect(requested()).toContain('/admin/');
    expect(requested()).toContain('/drafts/q1/');
  });
});
