import { afterEach, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

/** `/x` and `/x/` in a crawl (D439): one page when the server answers both with a page, both when it does not. */
const sites: TestServer[] = [];
afterEach(async () => {
  await Promise.all(sites.splice(0).map((site) => site.close()));
});

async function siteOf(routes: Record<string, RouteHandler>): Promise<TestServer> {
  const site = await startServer({ routes });
  sites.push(site);
  return site;
}

/** The static server routes by the path without its query, so `/x` and `/x/` are two routes. */
const both = (first: RouteHandler, second: RouteHandler) => ({ '/x': first, '/x/': second });
const anyPage = respond.html(page('<p>x</p>'));

async function crawl(site: TestServer, path = '', specs: Record<string, string> = {}) {
  const cwd = await tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: site.url, viewports: [1440] }), ...specs });
  const result = await runCli(['crawl', `${site.url}${path}`], { cwd });
  const { report } = await latestRun(cwd);
  const visited = report.pages.map((p: { url: string }) => p.url.slice(site.url.length)).sort();
  return { ...result, report, visited };
}

describe('a crawl of /x and /x/', () => {
  it('checks one page, the first seen, when the server answers both with a page', async () => {
    const site = await siteOf({ '/': respond.html(page('<a href="/x/">a</a> <a href="/x">b</a>')), ...both(anyPage, anyPage) });
    const run = await crawl(site);
    expect(run.code).toBe(0);
    expect(run.visited).toEqual(['/', '/x']);
  });

  it('keeps the start page when a page links to its other spelling', async () => {
    const site = await siteOf({ ...both(anyPage, respond.html(page('<a href="/x">self</a>'))) });
    const run = await crawl(site, '/x/');
    expect(run.visited).toEqual(['/x/']);
  });

  it('tells two queries apart', async () => {
    const site = await siteOf({ '/': respond.html(page('<a href="/x?p=1">a</a> <a href="/x/?p=2">b</a>')), ...both(anyPage, anyPage) });
    const run = await crawl(site);
    expect(run.visited).toEqual(['/', '/x/?p=2', '/x?p=1']);
  });

  it.each([
    ['/x', '/x/'],
    ['/x/', '/x'],
  ])('keeps both when %s is not found: it is a broken link, and %s a page', async (missing, found) => {
    const site = await siteOf({ '/': respond.html(page('<a href="/x/">a</a> <a href="/x">b</a>')), [missing]: respond.status(404), [found]: anyPage });
    const run = await crawl(site);
    expect(run.code).toBe(1);
    expect(run.visited).toEqual(['/', found]);
    const broken = run.report.findings.map((f: { message: string }) => f.message).filter((message: string) => message.startsWith('Link to '));
    expect(broken).toEqual([`Link to ${missing} returns 404`]);
  });

  it('keeps both when one is a page of a spec that was sent away and the other answers', async () => {
    const other = await siteOf({ '/': anyPage });
    const site = await siteOf({ '/': respond.html(page('<a href="/x">a</a> <a href="/x/">b</a>')), ...both(respond.redirect(`${other.url}/`), anyPage) });
    const run = await crawl(site, '', { 'smokejumper/specs/x.md': '---\nroute: /x\npurpose: p\nstatus: approved\n---\n' });
    expect(run.visited).toEqual(['/', '/x', '/x/']);
  });
});
