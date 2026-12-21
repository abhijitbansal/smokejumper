import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { buildReport, executeRun, InfraError, silentLogger, type RunPlan } from '../src/index';
import { page, tlsFront, startRunServers, mkSpecIn, basePlanOf, freshRunDir } from './run-harness';

describe('executeRun', () => {
  let browser: Browser;
  let server: TestServer;
  let other: TestServer;
  let root: string;

  const mkSpec = (name: string, frontmatter: string): Spec => mkSpecIn(root, name, frontmatter);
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
    it('a start URL redirected to the www. host of the same site crawls the www. origin, links and all, and says so', async () => {
      await fresh();
      // `www.localhost` is the same site as `localhost` and loopback, so no request leaves the machine
      const site = await startServer({
        routes: {
          '/': (req, res) => {
            const port = (req.headers.host ?? '').split(':')[1];
            return (req.headers.host ?? '').startsWith('www.') ? page('Home', '<a href="/inner">inner</a>')(req, res) : respond.redirect(`http://www.localhost:${port}/`)(req, res);
          },
          '/inner': page('Inner'),
        },
      });
      try {
        const start = `http://localhost:${site.port}/`;
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: start, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
        const wwwOrigin = `http://www.localhost:${site.port}`;
        expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${wwwOrigin}/`, `${wwwOrigin}/inner`]);
        expect(outcome.findings).toEqual([]);
        expect(outcome.warnings).toContain(`crawl origin moved to ${wwwOrigin}`);
      } finally {
        await site.close();
      }
    });

    it('a spec-covered start URL that a www. move sends to /login gates redirected-to-login and is not crawled as a login start page', async () => {
      await fresh();
      const site = await startServer({
        routes: {
          '/dashboard': (req, res) => {
            const port = (req.headers.host ?? '').split(':')[1];
            return (req.headers.host ?? '').startsWith('www.') ? respond.redirect('/login')(req, res) : respond.redirect(`http://www.localhost:${port}/login`)(req, res);
          },
          '/login': page('Login'),
        },
      });
      try {
        const spec = mkSpec('dashboard', 'route: /dashboard\npurpose: p\nstatus: approved');
        const start = `http://localhost:${site.port}/dashboard`;
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: start, specs: [spec], crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
        const wwwOrigin = `http://www.localhost:${site.port}`;
        expect(outcome.findings.map((f) => [f.route, f.checkId, f.target, f.gating])).toEqual([['/dashboard', 'page', 'redirected-to-login', true]]);
        expect(outcome.pages.map((p) => p.url)).toEqual([`${wwwOrigin}/dashboard`]);
        expect(outcome.warnings).toContain(`crawl origin moved to ${wwwOrigin}`);
      } finally {
        await site.close();
      }
    });

    // Final review A2: a crawl of a login-walled app used to admit /login as its first page and exit 0.
    it('a start URL with no spec that the probe sees sent to /login gates redirected-to-login and the login page is not crawled as a page', async () => {
      await fresh();
      const site = await startServer({
        routes: {
          '/': respond.redirect('/login'),
          '/login': page('Login', '<a href="/signup">sign up</a> <a href="/forgot">forgot</a>'),
          '/signup': page('Signup'),
          '/forgot': page('Forgot'),
        },
      });
      try {
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
        expect(outcome.findings.map((f) => [f.route, f.checkId, f.target, f.gating])).toEqual([['/', 'page', 'redirected-to-login', true]]);
        expect(outcome.pages.map((p) => new URL(p.url).pathname)).toEqual(['/']);
        // the start URL gates instead of being crawled as the login page, so there is no "crawled the login page" note
        expect(outcome.warnings).toEqual([]);
        const report = buildReport(outcome, { toolVersion: '0.0.0', runId: 'r', mode: 'crawl', baseURL: site.url, devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 }, { baseline: null, specs: [] });
        expect(report.summary.exitCode).toBe(1);
      } finally {
        await site.close();
      }
    });

    it('a start URL that is itself the login page is crawled as asked (positive control: no redirect, no finding)', async () => {
      await fresh();
      const site = await startServer({ routes: { '/login': page('Login', '<a href="/signup">sign up</a>'), '/signup': page('Signup') } });
      try {
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/login`, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
        expect(outcome.findings).toEqual([]);
        expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/login', '/signup']);
      } finally {
        await site.close();
      }
    });

    it('an http start URL that the site upgrades to https crawls the https origin, links and all, and says so', async () => {
      await fresh();
      const site = await startServer({ routes: { '/': page('Home', '<a href="/inner">inner</a>'), '/inner': page('Inner') } });
      const front = tlsFront(browser, site.port);
      try {
        const start = `http://localhost:${site.port}/`;
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: start, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser: front.browser },
        );
        const httpsOrigin = `https://localhost:${site.port}`;
        expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${httpsOrigin}/`, `${httpsOrigin}/inner`]);
        expect(outcome.findings).toEqual([]);
        expect(outcome.warnings).toEqual([`crawl origin moved to ${httpsOrigin}`]);
      } finally {
        front.restore();
        await site.close();
      }
    });

    // Final review A14: the chain HSTS preloading asks for, http://example.com to https://example.com to https://www.example.com.
    it('a start URL that moves twice (http to https, then to www.) crawls the last origin, links and all, and says so at each move', async () => {
      await fresh();
      const site = await startServer({
        routes: {
          '/start': (req, res) => respond.redirect(`https://localhost:${site.port}/hop`)(req, res),
          '/hop': (req, res) => respond.redirect(`https://www.localhost:${site.port}/home`)(req, res),
          '/home': page('Home', '<a href="/inner">inner</a>'),
          '/inner': page('Inner'),
        },
      });
      const front = tlsFront(browser, site.port, ['localhost', 'www.localhost']);
      try {
        const start = `http://localhost:${site.port}/start`;
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: start, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser: front.browser },
        );
        const last = `https://www.localhost:${site.port}`;
        expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${last}/home`, `${last}/inner`]);
        expect(outcome.findings).toEqual([]);
        expect(outcome.warnings).toEqual([`crawl origin moved to https://localhost:${site.port}`, `crawl origin moved to ${last}`]);
      } finally {
        front.restore();
        await site.close();
      }
    });

    it('a start URL that keeps changing origin stops after 3 moves with an error that names the last URL, never a crawl of a stranger', async () => {
      await fresh();
      const site = await startServer({
        routes: {
          '/s0': (req, res) => respond.redirect(`https://localhost:${site.port}/s1`)(req, res),
          '/s1': (req, res) => respond.redirect(`http://localhost:${site.port}/s2`)(req, res),
          '/s2': (req, res) => respond.redirect(`https://localhost:${site.port}/s3`)(req, res),
          '/s3': (req, res) => respond.redirect(`http://localhost:${site.port}/s4`)(req, res),
          '/s4': page('End'),
        },
      });
      const front = tlsFront(browser, site.port);
      try {
        const start = `http://localhost:${site.port}/s0`;
        const err = await executeRun(
          basePlan({ mode: 'crawl', baseURL: start, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser: front.browser },
        ).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(InfraError);
        expect((err as Error).message).toBe(
          `cannot crawl ${start}: it changes origin more than 3 times (the last redirect goes to http://localhost:${site.port}/s4); start the crawl at that URL`,
        );
      } finally {
        front.restore();
        await site.close();
      }
    });

    it('a start URL that moves to another site on its second hop is an InfraError that names where it went', async () => {
      await fresh();
      const site = await startServer({
        routes: {
          '/start': (req, res) => respond.redirect(`https://localhost:${site.port}/hop`)(req, res),
          '/hop': (req, res) => respond.redirect(`${other.url}/x`)(req, res),
        },
      });
      const front = tlsFront(browser, site.port);
      try {
        const start = `http://localhost:${site.port}/start`;
        await expect(
          executeRun(basePlan({ mode: 'crawl', baseURL: start, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }), {
            checks: [],
            log: silentLogger,
            browser: front.browser,
          }),
        ).rejects.toThrow(new RegExp(`redirects to ${other.url}/x.*another site`));
      } finally {
        front.restore();
        await site.close();
      }
    });

    it('a spec-covered http start URL that the site upgrades to https and sends to /login gates redirected-to-login', async () => {
      await fresh();
      const site = await startServer({ routes: { '/dashboard': respond.redirect('/login'), '/login': page('Login') } });
      const front = tlsFront(browser, site.port);
      try {
        const spec = mkSpec('dashboard', 'route: /dashboard\npurpose: p\nstatus: approved');
        const start = `http://localhost:${site.port}/dashboard`;
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: start, specs: [spec], crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser: front.browser },
        );
        const httpsOrigin = `https://localhost:${site.port}`;
        expect(outcome.findings.map((f) => [f.route, f.checkId, f.target, f.gating])).toEqual([['/dashboard', 'page', 'redirected-to-login', true]]);
        expect(outcome.pages.map((p) => p.url)).toEqual([`${httpsOrigin}/dashboard`]);
      } finally {
        front.restore();
        await site.close();
      }
    });

    // Cross-cutting 19: after `example.com` moves to `www.example.com`, navigation links written with the old host were
    // dropped by the page pass as another origin, so a crawl could end after one page with exit 0.
    it('after an origin move, a link written with the origin the crawl moved from is crawled on the current origin; a link to any other origin is still never requested', async () => {
      await fresh();
      const stranger = await startServer({ routes: { '/x': page('Stranger') } });
      const site = await startServer({
        routes: {
          '/': (req, res) => {
            const host = req.headers.host ?? '';
            if (!host.startsWith('www.')) return respond.redirect(`http://www.localhost:${site.port}/`)(req, res);
            return page('Home', `<a href="http://localhost:${site.port}/inner">old host</a> <a href="/own">own</a> <a href="${stranger.url}/x">stranger</a>`)(req, res);
          },
          '/inner': page('Inner'),
          '/own': page('Own'),
        },
      });
      try {
        const start = `http://localhost:${site.port}/`;
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: start, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
        const www = `http://www.localhost:${site.port}`;
        expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${www}/`, `${www}/inner`, `${www}/own`]);
        expect(outcome.findings).toEqual([]);
        expect(outcome.warnings).toEqual([`crawl origin moved to ${www}`]);
        // the old-host link was probed and loaded on the current origin, never on the old one
        expect(site.requests.filter((r) => r.url === '/inner').every((r) => (r.headers.host ?? '').startsWith('www.'))).toBe(true);
        expect(stranger.requests).toEqual([]);
      } finally {
        await site.close();
        await stranger.close();
      }
    });

    // P16 (3): `http.headers` are a secret for the app under test. A chain of moves used to trust every origin it passed
    // through, so an intermediate hop (here `www.`, or an `http` origin) was sent the header. One server answers for
    // every host (the Host header tells them apart), and `localhost` and `www.localhost` both loop back.

    describe('a saved sign-in is not sent to an origin reached by a downgrade from https to http', () => {
      const onWww = (r: { headers: { host?: string | undefined } }): boolean => (r.headers.host ?? '').startsWith('www.');
      /** a cookie that reaches `localhost` and its subdomains, with no `Secure` */
      const SESSION = `${JSON.stringify({ cookies: [{ name: 'sid', value: '1', domain: '.localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`;

      it('crawl.auth: the crawl ends with an error at the hop, and the http origin is never asked, with or without the cookie', async () => {
        await fresh();
        const site = await startServer({
          routes: {
            '/start': (req, res) => respond.redirect(`http://www.localhost:${site.port}/home`)(req, res),
            '/home': page('Home', '<a href="/inner">inner</a>'),
            '/inner': page('Inner'),
          },
        });
        const stateFile = join(root, 'state.json');
        await writeFile(stateFile, SESSION);
        const front = tlsFront(browser, site.port);
        try {
          const start = `https://localhost:${site.port}/start`;
          const plan = (auth?: string) =>
            basePlan({ mode: 'crawl', baseURL: start, crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440], ...(auth ? { auth } : {}) } });

          const signedIn = executeRun(plan('user'), {
            checks: [],
            log: silentLogger,
            browser: front.browser,
            auth: { storageStatePath: async () => stateFile },
          });

          await expect(signedIn).rejects.toThrow(/cannot crawl .*: it redirects to http:\/\/www\.localhost:\d+, over plain http/);
          // positive control: the sign-in was wired, so the start URL that the user typed was asked with it
          expect(site.requests.find((r) => r.url === '/start')?.headers.cookie).toContain('sid=1');
          expect(site.requests.filter(onWww)).toEqual([]);

          // control: with no sign-in the same chain is followed and read, as D145 says
          const anonymous = await executeRun(plan(), { checks: [], log: silentLogger, browser: front.browser });
          expect(anonymous.pages.map((p) => p.url).sort()).toEqual([`http://www.localhost:${site.port}/home`, `http://www.localhost:${site.port}/inner`]);
          expect(site.requests.filter(onWww).map((r) => r.url)).toContain('/home');
        } finally {
          front.restore();
          await site.close();
        }
      });
    });

    // F9: the Basic credentials of the link probe were tied to the origin of `baseURL`, so after the start URL moved to
    // `www.` (a trusted origin, D198) its probes carried none: protected links answered 401, and so did the start page.
    it('after the start URL moves to www., the probes of that origin carry the Basic credentials, and the crawl reads its pages', async () => {
      await fresh();
      const authorization = `Basic ${Buffer.from('ci:s3cret').toString('base64')}`;
      const protectedBy =
        (handler: RouteHandler): RouteHandler =>
        (req, res) =>
          req.headers.authorization === authorization ? handler(req, res) : void res.writeHead(401, { 'www-authenticate': 'Basic realm="preview"' }).end();
      const site = await startServer({
        routes: {
          '/': protectedBy((req, res) =>
            (req.headers.host ?? '').startsWith('www.')
              ? page('Home', '<a href="/inner">inner</a>')(req, res)
              : respond.redirect(`http://www.localhost:${site.port}/`)(req, res),
          ),
          '/inner': protectedBy(page('Inner')),
        },
      });
      try {
        const start = `http://localhost:${site.port}/`;
        const outcome = await executeRun(
          basePlan({
            mode: 'crawl',
            baseURL: start,
            http: { credentials: { username: 'ci', password: 's3cret' } },
            crawl: { startURL: start, maxPages: 10, excludes: [], viewports: [1440] },
          }),
          { checks: [], log: silentLogger, browser },
        );
        const www = `http://www.localhost:${site.port}`;
        expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${www}/`, `${www}/inner`]);
        expect(outcome.findings).toEqual([]);
        // a link probe is not a browser request: it sends no sec-fetch-dest
        const probesOnWww = site.requests.filter((r) => (r.headers.host ?? '').startsWith('www.') && r.headers['sec-fetch-dest'] === undefined);
        const inner = probesOnWww.filter((r) => r.url === '/inner').map((r) => r.headers.authorization);
        expect(inner.length).toBeGreaterThan(0); // the crawl did probe the link (positive control)
        expect(inner.every((h) => h === authorization)).toBe(true);
        // the start page's own probe on the moved-to origin ends with the credentials too (the first is bare, D198)
        expect(probesOnWww.filter((r) => r.url === '/').some((r) => r.headers.authorization === authorization)).toBe(true);
      } finally {
        await site.close();
      }
    });

    // D145: a redirect of the start URL to another path of the same origin is not an origin move
    it('a start URL that is redirected to another path of its own origin is crawled where it landed, with no origin warning and no finding', async () => {
      await fresh();
      const site = await startServer({
        routes: { '/old': respond.redirect('/home'), '/home': page('Home', '<a href="/inner">inner</a>'), '/inner': page('Inner') },
      });
      try {
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/old`, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
        expect(outcome.pages.map((p) => new URL(p.url).pathname)).toEqual(['/home', '/inner']);
        expect(outcome.warnings).toEqual([]);
        expect(outcome.findings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('a start URL that stays on its origin adds no origin warning', async () => {
      await fresh();
      const outcome = await executeRun(
        basePlan({ mode: 'crawl', crawl: { startURL: `${server.url}/b`, maxPages: 3, excludes: [], viewports: [1440] } }),
        { checks: [], log: silentLogger, browser },
      );
      expect(outcome.warnings.some((w) => w.includes('crawl origin moved'))).toBe(false);
    });

    // Final review F27: the exclude test ran on the requested path only, so a redirect to `/logout` was visited.
  });
});
