// A crawl of a site that refuses the browser (D451) and of an app with a hash router (D452), in a real browser. Every
// server is its own, on a loopback port.
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger, type RunPlan } from '../src/index';
import { page, findingCheck, basePlanOf, freshRunDir, mkSpecIn } from './run-harness';

/** 200 to the link probe, `status` to the browser: protection against automated visits answers by who asks. */
const refusesBrowser =
  (status: number, body = '<a href="/behind-the-refusal">behind</a>'): RouteHandler =>
  (req, res) => {
    res.writeHead(req.headers['sec-fetch-dest'] === 'document' ? status : 200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>blocked</title><h1>blocked</h1>${body}`);
  };

/** An app whose pages are drawn by a script from the hash, as a hash router draws them. */
const hashApp = (pages: Record<string, string>, script = ''): RouteHandler =>
  respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>App</title></head><body><main id="app"></main><script>
    const pages = ${JSON.stringify(pages)};
    const draw = () => { const key = location.hash.split('?')[0]; document.getElementById('app').innerHTML = pages[key] ?? pages['']; ${script} };
    addEventListener('hashchange', draw);
    draw();
  </script></body></html>`);

describe('a crawl in a real browser', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser.close();
  });

  const crawl = async (server: TestServer, over: Partial<RunPlan> = {}, forPath = '/nowhere') => {
    const root = await freshRunDir();
    return executeRun(
      basePlanOf(server, root, { mode: 'crawl', concurrency: 1, crawl: { startURL: `${server.url}/`, maxPages: 20, excludes: [], viewports: [1440] }, ...over }),
      { checks: [findingCheck({ forPath })], log: silentLogger, browser },
    );
  };
  const documentsAsked = (server: TestServer): string[] => server.requests.filter((r) => r.headers['sec-fetch-dest'] === 'document').map((r) => r.url);

  it('runs no check on a page that the site refused, keeps it as refused and says why', async () => {
    const server = await startServer({ routes: { '/': page('Home', '<a href="/a">a</a>'), '/a': refusesBrowser(403), '/behind-the-refusal': page('Behind') } });
    try {
      const outcome = await crawl(server, {}, '/a');
      expect(outcome.pages.map((p) => [new URL(p.url).pathname, p.status, p.incomplete ?? []])).toEqual([
        ['/', 200, []],
        ['/a', 403, ['refused']],
      ]);
      expect([outcome.findings, server.requests.filter((r) => r.url === '/behind-the-refusal')]).toEqual([[], []]);
      expect(outcome.warnings).toEqual(['the site refused 1 of 2 page checks (403), which looks like protection against automated visits; those pages were not checked']);
    } finally {
      await server.close();
    }
  });

  it('loads no further page after three refused page loads', async () => {
    const refused = Object.fromEntries(['/a', '/b', '/c', '/d', '/e'].map((path) => [path, refusesBrowser(429)]));
    const links = Object.keys(refused).map((path) => `<a href="${path}">${path}</a>`).join(' ');
    const server = await startServer({ routes: { '/': page('Home', links), ...refused } });
    try {
      const outcome = await crawl(server);
      expect(documentsAsked(server)).toEqual(['/', '/a', '/b', '/c']);
      expect(outcome.warnings[0]).toContain('at least 2 more links were not checked');
    } finally {
      await server.close();
    }
  });

  it('checks a page whose picture answers 403: only the document can refuse a page', async () => {
    const server = await startServer({ routes: { '/': page('Home', '<img src="/private.png" alt="x">'), '/private.png': respond.status(403) } });
    try {
      const outcome = await crawl(server, {}, '/');
      expect([outcome.pages.map((p) => p.incomplete), outcome.findings.map((f) => f.checkId), outcome.warnings]).toEqual([[undefined], ['overflow'], []]);
    } finally {
      await server.close();
    }
  });

  it('checks the page that refuses a run which sends http headers: that run is the owner of the site', async () => {
    const server = await startServer({ routes: { '/': page('Home', '<a href="/a">a</a>'), '/a': refusesBrowser(403, '<p>no</p>') } });
    try {
      const outcome = await crawl(server, { http: { headers: { 'x-preview': '1' } } }, '/a');
      expect([outcome.pages.map((p) => p.incomplete), outcome.findings.map((f) => f.route)]).toEqual([[undefined, undefined], ['/a']]);
    } finally {
      await server.close();
    }
  });

  /** 200 to the link probe (HEAD), 405 to the browser, and `plain` to a GET made outside the browser. */
  const turnsBrowserAway =
    (plain: number): RouteHandler =>
    (req, res) => {
      const browserLoad = req.headers['sec-fetch-dest'] === 'document';
      const status = req.method === 'HEAD' ? 200 : browserLoad ? 405 : plain;
      res.writeHead(status, { 'content-type': 'text/html', ...(status === 302 ? { location: '/' } : {}) });
      res.end('<!doctype html><title>no</title><h1>no</h1>');
    };
  const plainGets = (server: TestServer, path: string): number =>
    server.requests.filter((r) => r.url === path && r.method === 'GET' && r.headers['sec-fetch-dest'] !== 'document').length;
  const atTwoWidths = (server: TestServer): Partial<RunPlan> => ({ crawl: { startURL: `${server.url}/`, maxPages: 20, excludes: [], viewports: [375, 1440] } });

  it.each([[200], [302]])('reads a page as not checked when it answers the browser 405 and a plain GET %i, asked once', async (plain) => {
    const server = await startServer({ routes: { '/': page('Home', '<a href="/a">a</a>'), '/a': turnsBrowserAway(plain) } });
    try {
      const outcome = await crawl(server, atTwoWidths(server), '/a');
      expect(outcome.pages.filter((p) => new URL(p.url).pathname === '/a').map((p) => [p.viewport, p.status, p.incomplete])).toEqual([
        [375, 405, ['refused']],
        [1440, 405, ['refused']],
      ]);
      expect([outcome.findings, plainGets(server, '/a')]).toEqual([[], 1]);
      expect(outcome.warnings).toEqual([
        'the site refused 2 of 4 page checks (405), which looks like protection against automated visits; those pages were not checked',
        '/a@375,1440: not checked: the site turned this automated visit away (status 405)',
      ]);
    } finally {
      await server.close();
    }
  });

  it('checks a page that answers 405 to a plain GET as to the browser: the fault is the page, not the visit', async () => {
    const server = await startServer({ routes: { '/': page('Home', '<a href="/a">a</a>'), '/a': turnsBrowserAway(405) } });
    try {
      const outcome = await crawl(server, {}, '/a');
      expect(outcome.pages.map((p) => [new URL(p.url).pathname, p.status, p.incomplete ?? []])).toEqual([
        ['/', 200, []],
        ['/a', 405, []],
      ]);
      expect([outcome.findings.map((f) => [f.route, f.gating]), outcome.warnings, plainGets(server, '/a')]).toEqual([[['/a', true]], [], 1]);
    } finally {
      await server.close();
    }
  });

  it('reads a 405 page that robots.txt closes to robots as not checked, with no further request', async () => {
    const server = await startServer({ routes: { '/': turnsBrowserAway(405), '/robots.txt': respond.text(200, 'User-agent: *\nDisallow: /\n', 'text/plain') } });
    try {
      const outcome = await crawl(server, { crawl: { startURL: `${server.url}/`, maxPages: 20, excludes: [], viewports: [1440], obeyRobots: true } }, '/');
      expect([outcome.pages.map((p) => p.incomplete), outcome.findings]).toEqual([[['refused']], []]);
      expect(plainGets(server, '/')).toBe(0);
    } finally {
      await server.close();
    }
  });

  it('sends no plain GET for a 405 page once the site has answered 429', async () => {
    const server = await startServer({ routes: { '/': page('Home', '<a href="/a">a</a> <a href="/b">b</a>'), '/a': refusesBrowser(429, ''), '/b': turnsBrowserAway(200) } });
    try {
      const outcome = await crawl(server, {}, '/b');
      expect([plainGets(server, '/b'), outcome.findings.map((f) => f.route)]).toEqual([0, ['/b']]);
    } finally {
      await server.close();
    }
  });

  it('keeps a 405 a failure for a run that sends http headers: that run is the owner of the site', async () => {
    const server = await startServer({ routes: { '/': page('Home', '<a href="/a">a</a>'), '/a': turnsBrowserAway(200) } });
    try {
      const outcome = await crawl(server, { http: { headers: { 'x-preview': '1' } } }, '/a');
      expect([outcome.findings.map((f) => f.route), plainGets(server, '/a')]).toEqual([['/a'], 0]);
    } finally {
      await server.close();
    }
  });

  it('visits the pages of a hash router, the ones only a hash page links to, each with its own files', async () => {
    const server = await startServer({
      routes: { '/': hashApp({ '': '<h1>Home</h1><a href="#/a">a</a> <a href="#/b">b</a> <a href="#top">top</a>', '#/a': '<h1>A</h1><a href="#/c">c</a>', '#/b': '<h1>B</h1>', '#/c': '<h1>C</h1>' }) },
    });
    try {
      const outcome = await crawl(server);
      expect(outcome.pages.map((p) => p.route).sort()).toEqual(['/', '/#/a', '/#/b', '/#/c']);
      expect(new Set(outcome.pages.map((p) => p.screenshot)).size).toBe(4);
    } finally {
      await server.close();
    }
  });

  it('gates a hash page that the router sends to the login page', async () => {
    const server = await startServer({
      routes: { '/': hashApp({ '': '<h1>Home</h1><a href="#/account">account</a>', '#/login': '<h1>Sign in</h1>' }, "if (key === '#/account') location.hash = '#/login';") },
    });
    try {
      const outcome = await crawl(server);
      expect(outcome.findings.map((f) => [f.checkId, f.target, f.route, f.gating])).toEqual([['page', 'redirected-to-login', '/#/account', true]]);
    } finally {
      await server.close();
    }
  });

  it('never opens a logout link behind a hash on a crawl that sends credentials', async () => {
    const server = await startServer({
      routes: { '/': hashApp({ '': '<h1>Home</h1><a href="#/logout">out</a> <a href="#/a">a</a>', '#/a': '<h1>A</h1>', '#/logout': '<h1>Bye</h1>' }, "if (key === '#/logout') fetch('/signed-out');") },
    });
    try {
      const outcome = await crawl(server, { http: { headers: { 'x-preview': '1' } } });
      expect([outcome.pages.map((p) => p.route).sort(), outcome.skippedPaths, server.requests.filter((r) => r.url === '/signed-out')]).toEqual([['/', '/#/a'], ['/#/logout'], []]);
    } finally {
      await server.close();
    }
  });

  it('never takes a signed-in spec page to the logout page behind a hash that it redirects to', async () => {
    const server = await startServer({
      routes: {
        '/account': respond.redirect('/#/logout'),
        '/': hashApp({ '': '<h1>Home</h1>', '#/logout': '<h1>Bye</h1>' }, "if (key === '#/logout') fetch('/signed-out');"),
      },
    });
    try {
      const root = await freshRunDir();
      const stateFile = join(root, 'user.json');
      await writeFile(stateFile, '{"cookies":[],"origins":[]}');
      const spec = mkSpecIn(root, 'account', 'route: /account\npurpose: p\nauth: user\nstatus: approved');
      const outcome = await executeRun(
        basePlanOf(server, root, { specs: [spec], targets: [{ spec, url: '/account', viewports: [1440], flowViewport: null }] }),
        { checks: [], log: silentLogger, browser, auth: { storageStatePath: async () => stateFile } },
      );
      expect([server.requests.filter((r) => r.url !== '/account'), outcome.skippedPaths, outcome.findings.map((f) => [f.checkId, f.target, f.gating])]).toEqual([
        [],
        ['/#/logout'],
        [['page', 'unreachable', true]],
      ]);
    } finally {
      await server.close();
    }
  });

  it('saves the files of a hash page whose link is longer than a file name may be, one set for each', async () => {
    const long = `#/${'long-'.repeat(80)}`;
    const server = await startServer({
      routes: { '/': hashApp({ '': `<h1>Home</h1><a href="${long}a">a</a> <a href="${long}b">b</a>`, [`${long}a`]: '<h1>A</h1>', [`${long}b`]: '<h1>B</h1>' }) },
    });
    try {
      const outcome = await crawl(server);
      const screenshots = outcome.pages.map((p) => p.screenshot);
      expect([outcome.pages.length, new Set(screenshots).size, screenshots.every((s) => s !== undefined && basename(s).length <= 255), outcome.warnings]).toEqual([3, 3, true, []]);
    } finally {
      await server.close();
    }
  });
});
