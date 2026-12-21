import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, InfraError, silentLogger, type FlowExecutor, type FlowResult, type RunPlan } from '../src/index';
import { page, startRunServers, mkSpecIn, basePlanOf, freshRunDir, signedInCrawl } from './run-harness';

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

  describe('signed-in safety: a pass with a saved sign-in never requests a destructive path', () => {
    const { SIGNED_IN, requestedPaths, homeSite, crawl } = signedInCrawl({ browser: () => browser, root: () => root, mkSpec, basePlan, fresh });

    // An exclude glob is the user's never-visit list: a probe that carries the session stops before an excluded hop as it
    // does before a destructive one, whether the hop is the landing (F1, also for the first probe) or in the middle of a
    // chain (F2). A probe with no credentials keeps its 0.2 requests (D352).
    describe('an exclude glob stops a probe that carries the session before the hop (F1, F2, D352)', () => {
      const cookieHits = (site: TestServer, path: string) =>
        site.requests.filter((q) => q.url.split('?')[0] === path && String(q.headers.cookie ?? '').includes('sj_session')).length;
      const hits = (site: TestServer, path: string) => site.requests.filter((q) => q.url.split('?')[0] === path).length;
      const paths = (outcome: { pages: Array<{ url: string }> }) => outcome.pages.map((p) => new URL(p.url).pathname).sort();
      /** `/go` lands on an excluded path; `/a` passes through one on its way to `/done`. */
      const resetSite = () =>
        startServer({
          routes: {
            '/': page('Home', '<a href="/go">go</a> <a href="/a">a</a> <a href="/about">about</a>'),
            '/go': respond.redirect('/admin/reset-db'),
            '/a': respond.redirect('/admin/reset?all=1'),
            '/admin/reset-db': page('Reset db'),
            '/admin/reset': respond.redirect('/done'),
            '/done': page('Done'),
            '/about': page('About'),
          },
        });
      /** A crawl of `/` (or `startPath`); `signedIn` gives it `crawl.auth`, so every probe and page carries the session. */
      const crawlSigned = async (site: TestServer, over: { signedIn: boolean; excludes: string[]; startPath?: string }) => {
        await fresh();
        const stateFile = join(root, 'state.json');
        await writeFile(stateFile, SIGNED_IN);
        return executeRun(
          basePlan({
            mode: 'crawl',
            baseURL: site.url,
            crawl: {
              startURL: `${site.url}${over.startPath ?? '/'}`,
              maxPages: 10,
              excludes: over.excludes,
              viewports: [1440],
              ...(over.signedIn ? { auth: 'user' } : {}),
            },
          }),
          { checks: [], log: silentLogger, browser, auth: { storageStatePath: async () => stateFile } },
        );
      };

      it('F1: a signed-in first probe never asks an excluded landing, with or without the cookie, and names it as excluded', async () => {
        const site = await resetSite();
        try {
          const outcome = await crawlSigned(site, { signedIn: true, excludes: ['/admin/reset*'] });
          expect(hits(site, '/go')).toBeGreaterThan(0); // positive control: the link itself was asked
          expect(hits(site, '/admin/reset-db')).toBe(0);
          expect(paths(outcome)).not.toContain('/admin/reset-db');
          expect(outcome.excludedPaths).toEqual(['/admin/reset', '/admin/reset-db']);
          expect(outcome.skippedPaths).toBeUndefined(); // an exclude is not the safety list
          expect(outcome.warnings).toContain(`link ${site.url}/go redirects to the excluded path /admin/reset-db; not visited`);
        } finally {
          await site.close();
        }
      });

      it('F2: a signed-in chain that passes through an excluded hop stops there, and the page after it is not admitted', async () => {
        const site = await resetSite();
        try {
          const outcome = await crawlSigned(site, { signedIn: true, excludes: ['/admin/reset*'] });
          expect(hits(site, '/a')).toBeGreaterThan(0); // positive control: the chain was followed up to the hop
          expect(hits(site, '/admin/reset')).toBe(0);
          expect(hits(site, '/done')).toBe(0);
          expect(paths(outcome)).toEqual(['/', '/about']);
          expect(outcome.excludedPaths).toContain('/admin/reset');
          expect(outcome.warnings).toContain(`link ${site.url}/a redirects to the excluded path /admin/reset; not visited`);
        } finally {
          await site.close();
        }
      });

      it('the same signed-in crawl with no exclude asks both chains with the cookie and visits where they land (control)', async () => {
        const site = await resetSite();
        try {
          const outcome = await crawlSigned(site, { signedIn: true, excludes: [] });
          expect(paths(outcome)).toEqual(['/', '/about', '/admin/reset-db', '/done']);
          expect(cookieHits(site, '/admin/reset')).toBeGreaterThan(0);
          expect(cookieHits(site, '/admin/reset-db')).toBeGreaterThan(0);
          expect(outcome.excludedPaths).toBeUndefined();
        } finally {
          await site.close();
        }
      });

      it('an anonymous crawl keeps its 0.2 requests: the probe walks the chain, no cookie is sent, only a landing that is excluded is refused (control)', async () => {
        const site = await resetSite();
        try {
          const outcome = await crawlSigned(site, { signedIn: false, excludes: ['/admin/reset*'] });
          expect(hits(site, '/admin/reset')).toBeGreaterThan(0);
          expect(cookieHits(site, '/admin/reset')).toBe(0);
          expect(paths(outcome)).toEqual(['/', '/about', '/done']);
          expect(outcome.excludedPaths).toEqual(['/admin/reset-db']);
        } finally {
          await site.close();
        }
      });

      it('F2: a start URL whose chain passes through an excluded hop is an InfraError that names the hop, and the hop is never asked', async () => {
        const site = await resetSite();
        try {
          const err = await crawlSigned(site, { signedIn: true, excludes: ['/admin/reset*'], startPath: '/a' }).catch((e: unknown) => e);
          expect(err).toBeInstanceOf(InfraError);
          expect((err as Error).message).toBe(
            `cannot crawl ${site.url}/a: it redirects to /admin/reset, which is excluded (a built-in exclude or crawl.exclude), so no page would be visited`,
          );
          expect(hits(site, '/a')).toBeGreaterThan(0);
          expect(hits(site, '/admin/reset')).toBe(0);
        } finally {
          await site.close();
        }
      });
    });

    // F3, F14: the re-probe asks the landing with the landing's own sign-in, so its answer can be a bounce the first probe never
    // saw. Any answer that is not the landing itself refuses the link, which the report names, and a start URL exits 2.
    describe('a link whose signed-in re-probe does not end on the landing (F3, F14, D352)', () => {
      const cookieHits = (site: TestServer, path: string) =>
        site.requests.filter((q) => q.url.split('?')[0] === path && String(q.headers.cookie ?? '').includes('sj_session')).length;
      const hits = (site: TestServer, path: string) => site.requests.filter((q) => q.url.split('?')[0] === path).length;
      const SETTINGS = { route: '/account/[section]', url: '/account/settings' };
      /** An anonymous visitor reads `/account/settings`; with the session it is sent to `bounceTo` (nowhere when null). */
      const bounceSite = (bounceTo: string | null) =>
        startServer({
          routes: {
            '/': page('Home', '<a href="/go-settings">settings</a> <a href="/about">about</a>'),
            '/go-settings': respond.redirect('/account/settings'),
            '/account/settings': (req, res) =>
              bounceTo !== null && String(req.headers.cookie ?? '').includes('sj_session') ? respond.redirect(bounceTo)(req, res) : page('Settings')(req, res),
            '/account/overview': page('Overview'),
            '/account/logout': page('Logged out'),
            '/login': page('Login'),
            '/admin/reset-db': page('Reset db'),
            '/about': page('About'),
          },
        });
      const crawlSigned = async (site: TestServer, startPath: string, excludes: string[] = []) => {
        await fresh();
        const stateFile = join(root, 'state.json');
        await writeFile(stateFile, SIGNED_IN);
        const specs = [mkSpec('settings', `route: ${SETTINGS.route}\nurl: ${SETTINGS.url}\npurpose: p\nauth: user\nstatus: approved`)];
        return executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, specs, crawl: { startURL: `${site.url}${startPath}`, maxPages: 10, excludes, viewports: [1440] } }),
          { checks: [], log: silentLogger, browser, auth: { storageStatePath: async () => stateFile } },
        );
      };
      const paths = (outcome: { pages: Array<{ url: string }> }) => outcome.pages.map((p) => new URL(p.url).pathname).sort();

      it('a re-probe that leaves the origin refuses the link: the identity provider is never asked, the page is not visited, and the report names it', async () => {
        let siteUrl = '';
        const idp = await startServer({ routes: { '/authorize': (req, res) => respond.redirect(`${siteUrl}/account/logout`)(req, res) } });
        const site = await bounceSite(`${idp.url}/authorize`);
        siteUrl = site.url;
        try {
          const outcome = await crawlSigned(site, '/');
          expect(paths(outcome)).toEqual(['/', '/about']);
          expect(cookieHits(site, '/account/settings')).toBeGreaterThan(0); // positive control: the landing was asked with the session
          expect(hits(site, '/account/logout')).toBe(0);
          expect(idp.requests).toEqual([]);
          expect(outcome.warnings).toContain(
            `link ${site.url}/go-settings not visited: asked with its own sign-in, /account/settings redirects to another origin (${idp.url})`,
          );
          // /account/settings is no logout or delete path, and it was asked: the safety list is not where a bounce is named (B1)
          expect(outcome.skippedPaths).toBeUndefined();
          expect(outcome.excludedPaths).toBeUndefined();
        } finally {
          await site.close();
          await idp.close();
        }
      });

      it.each([
        ['the login page', '/login', 'redirects to the login page (/login)'],
        ['another path of the app', '/account/overview', 'redirects to /account/overview'],
      ])('a re-probe that lands on %s refuses the link and names it', async (_name, bounceTo, why) => {
        const site = await bounceSite(bounceTo);
        try {
          const outcome = await crawlSigned(site, '/');
          expect(paths(outcome)).toEqual(['/', '/about']);
          expect(cookieHits(site, '/account/settings')).toBeGreaterThan(0);
          expect(outcome.warnings).toContain(`link ${site.url}/go-settings not visited: asked with its own sign-in, /account/settings ${why}`);
          expect(outcome.skippedPaths).toBeUndefined();
          expect(outcome.excludedPaths).toBeUndefined();
        } finally {
          await site.close();
        }
      });

      it('a re-probe that lands on an excluded path never asks it with the session, and the link is named as excluded', async () => {
        const site = await bounceSite('/admin/reset-db');
        try {
          const outcome = await crawlSigned(site, '/', ['/admin/reset*']);
          expect(paths(outcome)).toEqual(['/', '/about']);
          expect(cookieHits(site, '/account/settings')).toBeGreaterThan(0);
          expect(hits(site, '/admin/reset-db')).toBe(0);
          expect(outcome.excludedPaths).toEqual(['/admin/reset-db']);
        } finally {
          await site.close();
        }
      });

      it('a re-probe that ends on the landing admits the link and visits it with the session (control)', async () => {
        const site = await bounceSite(null);
        try {
          const outcome = await crawlSigned(site, '/');
          expect(paths(outcome)).toEqual(['/', '/about', '/account/settings']);
          expect(cookieHits(site, '/account/settings')).toBeGreaterThan(0);
          expect(outcome.warnings).toEqual([]);
          expect(outcome.skippedPaths).toBeUndefined();
        } finally {
          await site.close();
        }
      });

      it('a start URL whose re-probe leaves the origin is an InfraError that names the origin only, and nothing is asked there', async () => {
        const idp = await startServer({ routes: { '/authorize': respond.status(200) } });
        const site = await bounceSite(`${idp.url}/authorize?state=secret-state-value`);
        try {
          const err = await crawlSigned(site, '/go-settings').catch((e: unknown) => e);
          expect(err).toBeInstanceOf(InfraError);
          expect((err as Error).message).toBe(
            `cannot crawl ${site.url}/go-settings: asked with its own sign-in, /account/settings redirects to another origin (${idp.url})`,
          );
          expect((err as Error).message).not.toContain('secret-state-value');
          expect(idp.requests).toEqual([]);
        } finally {
          await site.close();
          await idp.close();
        }
      });
    });

    // F4: a pass that carries credentials asks its page by hand first, hop by hop, as `plan` does. The browser does not hand a
    // redirect hop to a route, so the guard cannot stop a chain into a logout path, or one that leaves the origin and comes back.
    describe('a pass that carries credentials never loads a page whose redirect chain it cannot follow or that leaves the origin (F4, D352)', () => {
      const getsOf = (site: TestServer, path: string) => site.requests.filter((q) => q.method === 'GET' && q.url.split('?')[0] === path).length;
      const hits = (site: TestServer, path: string) => site.requests.filter((q) => q.url.split('?')[0] === path).length;
      const chain = (name: string, last: number, end: string): Record<string, RouteHandler> =>
        Object.fromEntries(Array.from({ length: last }, (_, i) => [`/${name}${i + 1}`, respond.redirect(i + 1 === last ? end : `/${name}${i + 2}`)]));
      let idp: TestServer;
      let appUrl = '';
      /** `/sso` and `/sso2` lead to an identity provider that sends the visitor back to `/logout`; `/bye` goes there at once. */
      const appSite = async () => {
        const site = await startServer({
          routes: {
            '/': page('Home', '<a href="/sso2">sso</a> <a href="/ok">ok</a>'),
            '/sso': respond.redirect(`${idp.url}/authorize`),
            '/sso2': respond.redirect(`${idp.url}/authorize`),
            '/bye': respond.redirect('/logout'),
            '/logout': page('Logged out'),
            '/deleted-items': page('Deleted items'),
            '/ok': page('Ok'),
            ...chain('long', 7, '/logout'),
            ...chain('five', 5, '/ok'),
          },
        });
        appUrl = site.url;
        return site;
      };
      const specRun = async (site: TestServer, route: string, opts: { auth?: boolean; headers?: boolean; flows?: boolean } = {}) => {
        await fresh();
        const stateFile = join(root, 'state.json');
        await writeFile(stateFile, SIGNED_IN);
        const flowCalls: string[] = [];
        const flows: FlowExecutor = {
          async run(_page, input): Promise<FlowResult> {
            flowCalls.push(input.flow.id);
            return { specId: input.spec.id, route, flowId: input.flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 };
          },
        };
        const spec = mkSpec(
          'guarded',
          `route: ${route}\npurpose: p\n${opts.auth === false ? '' : 'auth: user\n'}${opts.flows ? 'flows:\n  - id: buy\n    steps: [Click buy]\n' : ''}status: approved`,
        );
        const outcome = await executeRun(
          basePlan({
            baseURL: site.url,
            targets: [{ spec, url: route, viewports: opts.flows ? [] : [1440], flowViewport: opts.flows ? 1440 : null }],
            ...(opts.headers ? { http: { headers: { 'x-bypass': 'k1' } } } : {}),
          }),
          { checks: [], log: silentLogger, browser, ...(opts.flows ? { flows } : {}), auth: { storageStatePath: async () => stateFile } },
        );
        return { outcome, flowCalls };
      };
      beforeAll(async () => {
        idp = await startServer({ routes: { '/authorize': (req, res) => respond.redirect(`${appUrl}/logout`)(req, res) } });
      });
      afterAll(async () => {
        await idp.close();
      });
      beforeEach(() => {
        idp.requests.length = 0;
      });

      it('a page that sends the saved sign-in to another origin is refused before it is loaded: redirected-offsite, no request there or back into /logout', async () => {
        const site = await appSite();
        try {
          const { outcome } = await specRun(site, '/sso');
          expect(site.requests.find((q) => q.url === '/sso')?.headers.cookie).toContain('sj_session'); // positive control: the page was asked, with the session
          expect(getsOf(site, '/sso')).toBe(0); // by hand only: the browser never loaded it
          expect(idp.requests).toEqual([]);
          expect(hits(site, '/logout')).toBe(0);
          expect(outcome.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-offsite', true]]);
          expect(outcome.pages.map((p) => p.status)).toEqual([null]);
        } finally {
          await site.close();
        }
      });

      it('a page whose chain leads into /logout is refused: the logout path is never requested, the report names it, and the page gates', async () => {
        const site = await appSite();
        try {
          const { outcome } = await specRun(site, '/bye');
          expect(site.requests.find((q) => q.url === '/bye')?.headers.cookie).toContain('sj_session');
          expect(hits(site, '/logout')).toBe(0);
          expect(outcome.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'unreachable', true]]);
          expect(outcome.findings[0]!.message).toContain('it redirects to a logout or delete path (/logout)');
          expect(outcome.pages[0]!.skippedPaths).toEqual(['/logout']);
        } finally {
          await site.close();
        }
      });

      it('a page whose chain the probe cannot follow to its end (seven redirects) is refused, and the path at its end is never requested', async () => {
        const site = await appSite();
        try {
          const { outcome } = await specRun(site, '/long1');
          expect(hits(site, '/long5')).toBeGreaterThan(0); // positive control: the chain was followed as far as the probe goes
          expect(hits(site, '/long7')).toBe(0);
          expect(hits(site, '/logout')).toBe(0);
          expect(outcome.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'unreachable', true]]);
          expect(outcome.findings[0]!.message).toContain('its redirect chain could not be followed to its end');
        } finally {
          await site.close();
        }
      });

      it('a chain of five redirects to a plain page is loaded (the most the probe follows, control)', async () => {
        const site = await appSite();
        try {
          // http.headers, not a sign-in: a spec with auth reports a landing on another path as a problem of its own (D181)
          const { outcome } = await specRun(site, '/five1', { auth: false, headers: true });
          expect(outcome.findings).toEqual([]);
          expect(site.requests.find((q) => q.url === '/ok')?.headers['x-bypass']).toBe('k1');
          expect(getsOf(site, '/ok')).toBeGreaterThan(0);
        } finally {
          await site.close();
        }
      });

      it('a spec whose own route looks like a logout path is still loaded: the author chose that page (control)', async () => {
        const site = await appSite();
        try {
          const { outcome } = await specRun(site, '/deleted-items');
          expect(outcome.findings).toEqual([]);
          expect(getsOf(site, '/deleted-items')).toBeGreaterThan(0);
          expect(outcome.pages.map((p) => p.status)).toEqual([200]);
        } finally {
          await site.close();
        }
      });

      it('http.headers alone are enough: the chain into /logout is refused and the header goes only to the page', async () => {
        const site = await appSite();
        try {
          const { outcome } = await specRun(site, '/bye', { auth: false, headers: true });
          expect(site.requests.find((q) => q.url === '/bye')?.headers['x-bypass']).toBe('k1');
          expect(hits(site, '/logout')).toBe(0);
          expect(outcome.findings[0]!.message).toContain('it redirects to a logout or delete path (/logout)');
        } finally {
          await site.close();
        }
      });

      it('a flow pass refuses the same page: the flows are errors, the page gates, and nothing is requested at /logout', async () => {
        const site = await appSite();
        try {
          const { outcome, flowCalls } = await specRun(site, '/bye', { flows: true });
          expect(site.requests.find((q) => q.url === '/bye')?.headers.cookie).toContain('sj_session'); // positive control
          expect(hits(site, '/logout')).toBe(0);
          expect(flowCalls).toEqual([]);
          expect(outcome.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'error']]);
          expect(outcome.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'unreachable', true]]);
        } finally {
          await site.close();
        }
      });

      it('a pass with no sign-in and no http access keeps its 0.2 requests: the same page is loaded and no probe is sent (control)', async () => {
        const site = await appSite();
        try {
          const { outcome } = await specRun(site, '/bye', { auth: false });
          expect(getsOf(site, '/logout')).toBeGreaterThan(0);
          expect(site.requests.some((q) => q.method === 'HEAD')).toBe(false);
          expect(outcome.findings).toEqual([]);
        } finally {
          await site.close();
        }
      });

      it('a crawl that sends http.headers and finds a link to a spec page that leaves the origin refuses it before the load (keepRequested)', async () => {
        const site = await appSite();
        try {
          await fresh();
          const spec = mkSpec('sso', 'route: /sso2\npurpose: p\nstatus: approved');
          const outcome = await executeRun(
            basePlan({
              mode: 'crawl',
              baseURL: site.url,
              specs: [spec],
              http: { headers: { 'x-bypass': 'k1' } },
              crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] },
            }),
            { checks: [], log: silentLogger, browser },
          );
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/ok', '/sso2']); // positive control: the page was crawled
          expect(site.requests.find((q) => q.url === '/sso2')?.headers['x-bypass']).toBe('k1');
          expect(getsOf(site, '/sso2')).toBe(0);
          expect(idp.requests).toEqual([]);
          expect(outcome.findings.map((f) => [f.target, f.url.endsWith('/sso2')])).toEqual([['redirected-offsite', true]]);
        } finally {
          await site.close();
        }
      });
    });

    it('a signed-in crawl whose start URL redirects into a destructive path is an InfraError that names it and requests nothing there', async () => {
      const site = await homeSite();
      try {
        const err = await crawl(site, '/bye', true).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(InfraError);
        expect((err as Error).message).toBe(
          `cannot crawl ${site.url}/bye: it redirects to /logout, which a signed-in run never requests (logout and delete paths are skipped)`,
        );
        expect(requestedPaths(site)).not.toContain('/logout');
        expect(requestedPaths(site)).toContain('/bye'); // positive control: the start URL itself was probed
      } finally {
        await site.close();
      }
    });
  });
});
