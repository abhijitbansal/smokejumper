import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, InfraError, silentLogger, type CheckPlugin, type RunPlan } from '../src/index';
import { page, tlsFront, startRunServers, basePlanOf, freshRunDir } from './run-harness';

describe('executeRun', () => {
  let browser: Browser;
  let server: TestServer;
  let other: TestServer;
  let root: string;

  const basePlan = (over: Partial<RunPlan> = {}): RunPlan => basePlanOf(server, root, over);

  beforeAll(async () => {
    browser = await connectBrowser();
    ({ server, other } = await startRunServers());
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
    await other.close();
  });
  const fresh = async () => {
    root = await freshRunDir();
  };

  describe('crawl: where the start URL goes (D145)', () => {
    // P16 (3): `http.headers` are a secret for the app under test. A chain of moves used to trust every origin it passed
    // through, so an intermediate hop (here `www.`, or an `http` origin) was sent the header. One server answers for
    // every host (the Host header tells them apart), and `localhost` and `www.localhost` both loop back.
    describe('http.headers go only to the origin the start URL finally lands on, plus the origin typed (P16 3)', () => {
      const bypass = { headers: { 'x-bypass': 's3cret' } };
      const hostOf = (r: { headers: { host?: string | undefined } }): string => r.headers.host ?? '';
      const onWww = (r: { headers: { host?: string | undefined } }): boolean => hostOf(r).startsWith('www.');

      it('does not send the header to a hop the chain only passes through, and still sends it to the typed origin and the final one', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/': (req, res) => respond.redirect(`http://www.localhost:${site.port}/hop`)(req, res),
            '/hop': (req, res) => respond.redirect(`http://localhost:${site.port}/home`)(req, res),
            '/home': page('Home', '<a href="/inner">inner</a>'),
            '/inner': page('Inner'),
          },
        });
        try {
          const start = `http://localhost:${site.port}/`;
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: start, http: bypass, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser },
          );
          expect(outcome.pages.map((p) => p.url).sort()).toEqual([`http://localhost:${site.port}/home`, `http://localhost:${site.port}/inner`]);
          const www = site.requests.filter(onWww);
          expect(www.map((r) => r.url)).toContain('/hop'); // the chain did pass through www. (positive control)
          expect(www.filter((r) => r.headers['x-bypass'] !== undefined)).toEqual([]);
          // the typed origin and the origin the chain ends on are one origin: its probes and its page loads carry the header
          const home = site.requests.filter((r) => !onWww(r) && (r.url === '/home' || r.url === '/inner'));
          expect(home.length).toBeGreaterThanOrEqual(4);
          expect(home.map((r) => r.headers['x-bypass'])).toEqual(home.map(() => 's3cret'));
        } finally {
          await site.close();
        }
      });

      it('a protected final origin still crawls: the first probe without the header may be refused, then every request carries it', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/': (req, res) => {
              if (!onWww(req)) return respond.redirect(`http://www.localhost:${site.port}/`)(req, res);
              if (req.headers['x-bypass'] !== 's3cret') return respond.status(401)(req, res);
              return page('Home', '<a href="/inner">inner</a>')(req, res);
            },
            '/inner': (req, res) => (req.headers['x-bypass'] === 's3cret' ? page('Inner')(req, res) : respond.status(401)(req, res)),
          },
        });
        try {
          const start = `http://localhost:${site.port}/`;
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: start, http: bypass, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser },
          );
          const wwwOrigin = `http://www.localhost:${site.port}`;
          expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${wwwOrigin}/`, `${wwwOrigin}/inner`]);
          expect(outcome.findings).toEqual([]);
          // the probe of www. before it is known to be the last origin carries nothing; every request after the first
          // one that carries the header carries it too (a HEAD and a GET may both go out bare)
          const www = site.requests.filter(onWww).map((r) => r.headers['x-bypass'] !== undefined);
          expect(www[0]).toBe(false);
          expect(www.indexOf(true)).toBeGreaterThan(0);
          expect(www.slice(www.indexOf(true)).every(Boolean)).toBe(true);
        } finally {
          await site.close();
        }
      });

      /** A check that probes /probe on both the www. and the typed origin, recording each status. */
      const probeBothOrigins = (site: TestServer, probed: Array<{ origin: string; status: number | null }>): CheckPlugin => ({
        id: 'broken-links',
        listener: false,
        create: (ctx) => ({
          async setup() {},
          async collect() {
            for (const origin of [`http://www.localhost:${site.port}`, `http://localhost:${site.port}`]) {
              probed.push({ origin, status: (await ctx.links.check(`${origin}/probe`)).status });
            }
          },
          async evaluate() {
            return [];
          },
        }),
      });

      // Mcore1 m2: a hop that answers 200 to the bare probe is trusted and probed again with the header; when only that
      // authorized probe shows a further move, the hop was never the last origin and must not stay trusted.
      it('a hop that redirects only when the header is present is not trusted after that move: a later probe of it carries no header', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/': (req, res) => {
              if (!onWww(req)) return respond.redirect(`http://www.localhost:${site.port}/`)(req, res);
              // www. looks like a plain page to a bare probe, and moves on to the typed host only for an authorized one
              if (req.headers['x-bypass'] === 's3cret') return respond.redirect(`http://localhost:${site.port}/home`)(req, res);
              return page('Hop')(req, res);
            },
            '/home': page('Home'),
            '/probe': page('Probe'),
          },
        });
        const probed: Array<{ origin: string; status: number | null }> = [];
        const asker = probeBothOrigins(site, probed);
        try {
          const start = `http://localhost:${site.port}/`;
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: start, http: bypass, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [asker], log: silentLogger, browser },
          );
          expect(outcome.pages.map((p) => p.url)).toEqual([`http://localhost:${site.port}/home`]);
          // both probes were answered (positive control: the asker ran and reached the server)
          expect(probed.map((p) => p.status)).toEqual([200, 200]);
          const wwwProbe = site.requests.filter((r) => onWww(r) && r.url === '/probe');
          expect(wwwProbe.length).toBeGreaterThan(0);
          expect(wwwProbe.filter((r) => r.headers['x-bypass'] !== undefined)).toEqual([]);
          // the typed origin is still trusted, so its probe carries the header
          const typedProbe = site.requests.filter((r) => !onWww(r) && r.url === '/probe');
          expect(typedProbe.length).toBeGreaterThan(0);
          expect(typedProbe.map((r) => r.headers['x-bypass'])).toEqual(typedProbe.map(() => 's3cret'));
          // the one send D198 accepts: the re-probe of the hop itself
          const sentToWww = site.requests.filter((r) => onWww(r) && r.headers['x-bypass'] !== undefined);
          expect(sentToWww.map((r) => r.url)).toEqual(sentToWww.map(() => '/'));
        } finally {
          await site.close();
        }
      });

      // `http` also carries the TLS opt-out: the page pass builds its browser context from it, so the origin the crawl
      // ends on must still get it when `http` holds no header or credential (a self-signed https preview).
      it('a moved-to origin keeps the TLS opt-out for its pages when http holds no header and no credential', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/': (req, res) =>
              (req.headers.host ?? '').startsWith('www.') ? page('Home', '<a href="/inner">inner</a>')(req, res) : respond.redirect(`http://www.localhost:${site.port}/`)(req, res),
            '/inner': page('Inner'),
          },
        });
        const contexts: Array<boolean | undefined> = [];
        const realNew = browser.newContext.bind(browser);
        const spy = vi.spyOn(browser, 'newContext').mockImplementation(async (options) => {
          contexts.push(options?.ignoreHTTPSErrors);
          return realNew(options);
        });
        try {
          const start = `http://localhost:${site.port}/`;
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: start, http: { ignoreHTTPSErrors: true }, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser },
          );
          expect(outcome.pages.map((p) => p.url).sort()).toEqual([`http://www.localhost:${site.port}/`, `http://www.localhost:${site.port}/inner`]);
          expect(contexts).toEqual([true, true, true]); // one browser context per page and one for the icon, each with the opt-out
        } finally {
          spy.mockRestore();
          await site.close();
        }
      });

      it('a hop that downgrades from https to http is followed but never sent the header, and the crawl says so (D145 stands)', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/start': (req, res) => respond.redirect(`http://www.localhost:${site.port}/home`)(req, res),
            '/home': page('Home', '<a href="/inner">inner</a>'),
            '/inner': page('Inner'),
          },
        });
        const front = tlsFront(browser, site.port);
        try {
          const start = `https://localhost:${site.port}/start`;
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: start, http: bypass, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser: front.browser },
          );
          const down = `http://www.localhost:${site.port}`;
          expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${down}/home`, `${down}/inner`]);
          const www = site.requests.filter(onWww);
          expect(www.map((r) => r.url)).toContain('/inner'); // the crawl read the downgraded origin (positive control)
          expect(www.filter((r) => r.headers['x-bypass'] !== undefined)).toEqual([]);
          // the origin the user typed still gets the header
          expect(site.requests.find((r) => r.url === '/start')?.headers['x-bypass']).toBe('s3cret');
          expect(outcome.warnings).toContain(`crawl origin moved to ${down}`);
          expect(outcome.warnings.filter((w) => w.includes('downgrade'))).toEqual([
            `crawl origin ${down} was reached by a downgrade from https to http; http.headers and http.credentials are not sent to it`,
          ]);
        } finally {
          front.restore();
          await site.close();
        }
      });

      // The downgrade is sticky while the chain stays on http: https to http://www. to http://apex is one downgrade, so the
      // origin it ends on is never trusted by the same-scheme move that follows the downgrading one. The typed origin is
      // fronted (https stand-in on `site`); the two http hops are a second plain server, so the stand-in does not turn the
      // final http origin back into https.
      it('a downgrade stays a downgrade across a further http hop: the origin it ends on never gets the header (https to http://www. to http://apex)', async () => {
        await fresh();
        const plain = await startServer({
          routes: {
            '/hop': (req, res) => respond.redirect(`http://localhost:${plain.port}/home`)(req, res),
            '/home': page('Home', '<a href="/inner">inner</a>'),
            '/inner': page('Inner'),
          },
        });
        const site = await startServer({
          routes: { '/start': (req, res) => respond.redirect(`http://www.localhost:${plain.port}/hop`)(req, res) },
        });
        const front = tlsFront(browser, site.port);
        try {
          const start = `https://localhost:${site.port}/start`;
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: start, http: bypass, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser: front.browser },
          );
          const down = `http://localhost:${plain.port}`;
          expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${down}/home`, `${down}/inner`]); // followed, and read (positive control)
          expect(site.requests.find((r) => r.url === '/start')?.headers['x-bypass']).toBe('s3cret'); // the header is wired for the typed origin
          expect(plain.requests.map((r) => r.url)).toContain('/inner'); // the crawl really reached the http origin (positive control)
          expect(plain.requests.filter((r) => r.headers['x-bypass'] !== undefined)).toEqual([]);
          expect(outcome.warnings.filter((w) => w.includes('downgrade'))).toEqual([
            `crawl origin ${down} was reached by a downgrade from https to http; http.headers and http.credentials are not sent to it`,
          ]);
        } finally {
          front.restore();
          await site.close();
          await plain.close();
        }
      });

      it('an https origin the chain reaches after a downgrade is trusted again: only the http hop is bare (the https to http to https chain)', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/start': (req, res) => respond.redirect(`http://www.localhost:${site.port}/hop`)(req, res),
            '/hop': (req, res) => respond.redirect(`https://www.localhost:${site.port}/home`)(req, res),
            '/home': page('Home'),
          },
        });
        const front = tlsFront(browser, site.port, ['localhost', 'www.localhost']);
        try {
          const start = `https://localhost:${site.port}/start`;
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: start, http: bypass, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser: front.browser },
          );
          expect(outcome.pages.map((p) => p.url)).toEqual([`https://www.localhost:${site.port}/home`]);
          // the link probes name their host; a page load of the https stand-in is served from 127.0.0.1 and says nothing
          const byPath = (path: string) => site.requests.filter((r) => onWww(r) && r.url === path).map((r) => r.headers['x-bypass']);
          expect(byPath('/hop').length).toBeGreaterThan(0);
          expect(byPath('/hop').every((h) => h === undefined)).toBe(true);
          // the last origin is probed bare once, to learn that no further hop follows, then with the header
          const home = byPath('/home');
          expect(home[0]).toBeUndefined();
          expect(home.indexOf('s3cret')).toBeGreaterThan(0);
          expect(home.slice(home.indexOf('s3cret')).every((h) => h === 's3cret')).toBe(true);
          expect(outcome.warnings.some((w) => w.includes('downgrade'))).toBe(false);
        } finally {
          front.restore();
          await site.close();
        }
      });
    });

    // Final review F27: the exclude test ran on the requested path only, so a redirect to `/logout` was visited.
    describe('a start URL or link that lands on an excluded path', () => {
      it('a start URL that redirects to an excluded path is an InfraError that names where it lands, never a crawl of it', async () => {
        await fresh();
        const site = await startServer({ routes: { '/': respond.redirect('/logout'), '/logout': page('Logged out') } });
        try {
          const err = await executeRun(
            basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/`, maxPages: 5, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser },
          ).catch((e: unknown) => e);
          expect(err).toBeInstanceOf(InfraError);
          expect((err as Error).message).toBe(
            `cannot crawl ${site.url}/: it lands on /logout, which is excluded (a built-in exclude or crawl.exclude), so no page would be visited`,
          );
          expect(site.requests.filter((r) => r.headers['sec-fetch-dest'] === 'document')).toEqual([]);
        } finally {
          await site.close();
        }
      });

      it('a link that the server redirects to an excluded path is never opened in the browser and warns; a link redirected to an allowed path is crawled where it lands', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/': page('Home', '<a href="/bye?from=nav">bye</a> <a href="/ok">ok</a>'),
            '/bye': respond.redirect('/logout'),
            '/ok': respond.redirect('/fine'),
            '/logout': page('Logged out'),
            '/fine': page('Fine'),
          },
        });
        try {
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser },
          );
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/fine']);
          // the link probe asks for /logout, the browser never does
          expect(site.requests.filter((r) => r.url === '/logout' && r.headers['sec-fetch-dest'] === 'document')).toEqual([]);
          expect(outcome.warnings).toEqual([`link ${site.url}/bye redirects to the excluded path /logout; not visited`]);
        } finally {
          await site.close();
        }
      });

      it('warns once for a link that two pages both carry, in the same round', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/': page('Home', '<a href="/p1">p1</a> <a href="/p2">p2</a>'),
            '/p1': page('P1', '<a href="/bye">bye</a>'),
            '/p2': page('P2', '<a href="/bye">bye</a>'),
            '/bye': respond.redirect('/logout'),
            '/logout': page('Logged out'),
          },
        });
        try {
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser },
          );
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/p1', '/p2']);
          expect(outcome.warnings).toEqual([`link ${site.url}/bye redirects to the excluded path /logout; not visited`]);
        } finally {
          await site.close();
        }
      });

      it('an excluded landing does not use up a maxPages slot', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/': page('Home', '<a href="/bye">bye</a> <a href="/fine">fine</a>'),
            '/bye': respond.redirect('/logout'),
            '/logout': page('Logged out'),
            '/fine': page('Fine'),
          },
        });
        try {
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/`, maxPages: 2, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser },
          );
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/fine']);
          expect(outcome.warnings.some((w) => w.startsWith('page limit reached'))).toBe(false);
          expect(outcome.crawl).toEqual({ maxPages: 2, moreFound: 0 });
        } finally {
          await site.close();
        }
      });
    });

    it.each([
      ['a built-in exclude', '/logout', []],
      ['a configured exclude', '/a', ['/a']],
    ])('an excluded start URL (%s) is an InfraError that names the exclusion, never 0 pages', async (_name, path, excludes) => {
      await fresh();
      // an InfraError is what the CLI turns into exit 2
      const err = await executeRun(
        basePlan({ mode: 'crawl', crawl: { startURL: `${server.url}${path}`, maxPages: 5, excludes, viewports: [1440] } }),
        { checks: [], log: silentLogger, browser },
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(InfraError);
      expect((err as Error).message).toMatch(new RegExp(`${path}.*excluded`));
    });
  });
});
