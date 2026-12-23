import { afterEach, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

/** `crawl.robots` (D439): when a crawl obeys robots.txt, and that it never ends up empty without saying so. */
const sites: TestServer[] = [];
afterEach(async () => {
  await Promise.all(sites.splice(0).map((site) => site.close()));
});

const HOME = '<a href="/open">open</a> <a href="/private/a">private</a> <a href="/hop">hop</a>';
const RULES = 'User-agent: *\nDisallow: /private\n';
const robotsText = (body: string): RouteHandler => respond.text(200, body);

async function siteWith(robots: RouteHandler | undefined, home = HOME): Promise<TestServer> {
  const site = await startServer({
    routes: {
      '/': respond.html(page(home)),
      '/open': respond.html(page('<p>open</p>')),
      '/private/a': respond.html(page('<p>private</p>')),
      '/private/b': respond.html(page('<p>private</p>')),
      // an allowed address that leads to one the rules leave out
      '/hop': respond.redirect('/private/b'),
      ...(robots ? { '/robots.txt': robots } : {}),
    },
  });
  sites.push(site);
  return site;
}

/** A config whose `baseURL` is another site, so the crawl of `site` is anonymous; nothing listens there. */
const ELSEWHERE = 'http://127.0.0.1:9';

async function crawl(site: TestServer, options: { baseURL?: string; crawl?: Record<string, unknown>; flags?: string[] } = {}) {
  const cwd = await tempProject({
    'smokejumper.config.yaml': configYaml({ baseURL: options.baseURL ?? ELSEWHERE, viewports: [1440], ...(options.crawl ? { crawl: options.crawl } : {}) }),
  });
  const result = await runCli(['crawl', site.url, ...(options.flags ?? [])], { cwd });
  const paths = [...new Set(site.requests.map((q) => q.url))];
  return { ...result, cwd, paths, privatePaths: paths.filter((path) => path.startsWith('/private')).sort() };
}

const warningsOf = async (cwd: string): Promise<string[]> => (await latestRun(cwd)).report.warnings.filter((line: string) => line.startsWith('robots.txt'));

describe('a crawl of a site that is not the baseURL', () => {
  it('requests nothing that robots.txt disallows, linked or behind a redirect, and says how many it left out', async () => {
    const site = await siteWith(robotsText(RULES));
    const run = await crawl(site);
    expect(run.code).toBe(0);
    expect(run.privatePaths).toEqual([]);
    expect(run.paths).toEqual(expect.arrayContaining(['/robots.txt', '/open', '/hop']));
    expect(site.requests.filter((q) => q.url === '/robots.txt')).toHaveLength(1);
    const line = `robots.txt of ${site.url} left out 2 links; --ignore-robots (or crawl.robots: ignore) checks them`;
    expect(await warningsOf(run.cwd)).toEqual([line]);
    expect(run.stderr).toContain(line);
  });

  it.each([
    ['--ignore-robots', { flags: ['--ignore-robots'] }],
    ['crawl.robots: ignore', { crawl: { robots: 'ignore' } }],
  ])('requests them with %s, and does not read the file', async (_what, options) => {
    const site = await siteWith(robotsText(RULES));
    const run = await crawl(site, options);
    expect(run.privatePaths).toEqual(['/private/a', '/private/b']);
    expect(run.paths).not.toContain('/robots.txt');
  });

  it('visits the start page although every page is disallowed, and says that it is the only one', async () => {
    const site = await siteWith(robotsText('User-agent: *\nDisallow: /\n'));
    const run = await crawl(site);
    expect(run.code).toBe(0);
    expect((await latestRun(run.cwd)).report.pages.map((p: { url: string }) => p.url)).toEqual([`${site.url}/`]);
    const line = `robots.txt of ${site.url} left out 3 links and only the start page was checked; --ignore-robots (or crawl.robots: ignore) checks them, and --project takes this address as the config's own app`;
    expect(await warningsOf(run.cwd)).toEqual([line]);
    expect(run.stderr).toContain(line);
  });

  it.each([
    ['is missing', undefined],
    ['is an HTML page', respond.html(RULES)],
    ['is sent with another status', respond.text(503, RULES)],
    ['redirects to a logout path', respond.redirect('/logout')],
    ['redirects to a page with a query that acts', respond.redirect('/cart?add-to-cart=7')],
  ])('has no rules when robots.txt %s', async (_what, robots) => {
    const site = await siteWith(robots);
    const run = await crawl(site);
    expect(run.privatePaths).toEqual(['/private/a', '/private/b']);
    expect(run.paths.filter((path) => path.startsWith('/logout') || path.startsWith('/cart'))).toEqual([]);
    expect(await warningsOf(run.cwd)).toEqual([]);
  });

  it('has no rules when robots.txt is over 500 KB, and says so', async () => {
    const site = await siteWith(robotsText(`${RULES}${'#'.repeat(500_000)}\n`));
    const run = await crawl(site);
    expect(run.privatePaths).toEqual(['/private/a', '/private/b']);
    expect(await warningsOf(run.cwd)).toEqual([`robots.txt of ${site.url} is over 500 KB; its rules are not applied`]);
  });

  it('never follows robots.txt to another origin', async () => {
    const other = await siteWith(robotsText(RULES));
    const site = await siteWith(respond.redirect(`${other.url}/robots.txt`));
    const run = await crawl(site);
    expect(other.requests).toEqual([]);
    expect(run.privatePaths).toEqual(['/private/a', '/private/b']);
  });

  it('follows a redirect of robots.txt on its own origin', async () => {
    const site = await startServer({
      routes: {
        '/': respond.html(page('<a href="/private/a">private</a>')),
        '/robots.txt': respond.redirect('/files/robots.txt'),
        '/files/robots.txt': robotsText(RULES),
      },
    });
    sites.push(site);
    const run = await crawl(site);
    expect(run.privatePaths).toEqual([]);
  });
});

describe('a crawl of the project itself', () => {
  it('does not read robots.txt', async () => {
    const site = await siteWith(robotsText(RULES));
    const run = await crawl(site, { baseURL: site.url });
    expect(run.privatePaths).toEqual(['/private/a', '/private/b']);
    expect(run.paths).not.toContain('/robots.txt');
  });

  it('obeys it with crawl.robots: respect', async () => {
    const site = await siteWith(robotsText(RULES));
    const run = await crawl(site, { baseURL: site.url, crawl: { robots: 'respect' } });
    expect(run.privatePaths).toEqual([]);
    expect(run.paths).toContain('/open');
  });
});
