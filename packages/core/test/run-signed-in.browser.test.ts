import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, InfraError, silentLogger, type RunPlan } from '../src/index';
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
    const { DESTRUCTIVE, SIGNED_IN, requestedPaths, homeSite, crawl } = signedInCrawl({ browser: () => browser, root: () => root, mkSpec, basePlan, fresh });

    it('visits /about, requests no destructive path, and records every path it did not request on the page', async () => {
      const site = await homeSite();
      try {
        // only the start page has a spec that signs in: `/bye` and `/about` have none, yet a link found on the signed-in page is
        // admitted with a probe that never requests a destructive hop, so `/bye` to `/logout` is not requested
        const outcome = await crawl(site, '/', true);
        expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']);
        for (const p of DESTRUCTIVE) expect(requestedPaths(site), p).not.toContain(p);
        expect(requestedPaths(site)).toContain('/about'); // positive control: the crawl ran
        expect(requestedPaths(site)).toContain('/bye'); // the probe of the redirecting link ran, and stopped at its second hop
        expect(outcome.pages[0]!.skippedPaths).toEqual(['/Account/LogOff', '/account/delete', '/logout', '/users/sign_out']);
        expect(outcome.pages[1]!.skippedPaths).toBeUndefined();
        // the outcome holds the union of the pages' lists and what admission skipped, sorted and distinct
        expect(outcome.skippedPaths).toEqual(['/Account/LogOff', '/account/delete', '/logout', '/users/sign_out']);
      } finally {
        await site.close();
      }
    });

    it('an anonymous crawl of the same site keeps its 0.2 requests and records nothing (control)', async () => {
      const site = await homeSite();
      try {
        const outcome = await crawl(site, '/', false);
        expect(requestedPaths(site)).toContain('/account/delete');
        expect(requestedPaths(site)).toContain('/Account/LogOff');
        for (const p of outcome.pages) expect(p.skippedPaths, p.url).toBeUndefined();
        expect(outcome.skippedPaths).toBeUndefined();
      } finally {
        await site.close();
      }
    });

    it('records /unsubscribe/<token> once as /unsubscribe/REDACTED and keeps both tokens out of the outcome', async () => {
      const tokenA = randomUUID();
      const tokenB = randomUUID();
      expect([tokenA.length, tokenB.length]).toEqual([36, 36]);
      const site = await startServer({
        routes: { '/mail': page('Mail', `<a href="/unsubscribe/${tokenA}">a</a> <a href="/unsubscribe/${tokenB}">b</a>`) },
      });
      try {
        const outcome = await crawl(site, '/mail', true);
        expect(outcome.pages.map((p) => p.skippedPaths)).toEqual([['/unsubscribe/REDACTED']]);
        expect(outcome.skippedPaths).toEqual(['/unsubscribe/REDACTED']);
        expect(requestedPaths(site).some((p) => p.startsWith('/unsubscribe'))).toBe(false);
        const text = JSON.stringify(outcome);
        expect(text).not.toContain(tokenA);
        expect(text).not.toContain(tokenB);
      } finally {
        await site.close();
      }
    });

    it('a direct link to /logout on a signed-in page is on the safety list, not on the excluded list (D304)', async () => {
      const site = await startServer({ routes: { '/': page('Home', '<a href="/logout">out</a> <a href="/Logout">out</a> <a href="/about">about</a>'), '/about': page('About') } });
      try {
        const outcome = await crawl(site, '/', true);
        expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']); // positive control: the crawl ran
        expect(requestedPaths(site)).not.toContain('/logout');
        expect(requestedPaths(site)).not.toContain('/Logout');
        expect(outcome.skippedPaths).toEqual(['/Logout', '/logout']);
        expect(outcome.excludedPaths).toBeUndefined();
      } finally {
        await site.close();
      }
    });

    it('the same link on an anonymous page is only excluded (control)', async () => {
      const site = await startServer({ routes: { '/': page('Home', '<a href="/logout">out</a> <a href="/about">about</a>'), '/about': page('About') } });
      try {
        const outcome = await crawl(site, '/', false);
        expect(outcome.skippedPaths).toBeUndefined();
        expect(outcome.excludedPaths).toEqual(['/logout']);
      } finally {
        await site.close();
      }
    });

    it('a signed-in crawl that starts on a destructive path is an InfraError and requests nothing', async () => {
      const site = await homeSite();
      try {
        const err = await crawl(site, '/account/delete', true).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(InfraError);
        expect((err as Error).message).toBe(
          `cannot crawl ${site.url}/account/delete: the start path /account/delete is a logout or delete path, which a signed-in run never requests`,
        );
        expect(site.requests).toEqual([]);
      } finally {
        await site.close();
      }
    });

    describe('a link that an anonymous page redirects into a path that a spec with auth covers (D304)', () => {
      const cookieHits = (site: TestServer, path: string) =>
        site.requests.filter((q) => q.url.split('?')[0] === path && String(q.headers.cookie ?? '').includes('sj_session')).length;
      const redirectSite = () =>
        startServer({
          routes: {
            '/': page('Home', '<a href="/go">go</a> <a href="/go-settings">settings</a> <a href="/about">about</a>'),
            '/go': respond.redirect('/account/delete'),
            '/go-settings': respond.redirect('/account/settings'),
            '/account/delete': page('Delete'),
            '/account/settings': page('Settings'),
            '/about': page('About'),
          },
        });
      /** `/` and `/go` have no spec; the one spec signs in for every path under /account. */
      const crawlFrom = async (site: TestServer, startPath: string, withSpec: boolean) => {
        await fresh();
        const stateFile = join(root, 'state.json');
        await writeFile(stateFile, SIGNED_IN);
        const specs = withSpec ? [mkSpec('account', 'route: /account/[section]\nurl: /account/settings\npurpose: p\nauth: user\nstatus: approved')] : [];
        return executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, specs, crawl: { startURL: `${site.url}${startPath}`, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser, auth: { storageStatePath: async () => stateFile } },
        );
      };

      it('is not visited with the session: the cookie never reaches /account/delete, and the path is on the safety list', async () => {
        const site = await redirectSite();
        try {
          const outcome = await crawlFrom(site, '/', true);
          // positive control: the signed-in page that the same kind of link lands on is visited with the cookie
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about', '/account/settings']);
          expect(cookieHits(site, '/account/settings')).toBeGreaterThan(0);
          expect(cookieHits(site, '/account/delete')).toBe(0);
          expect(outcome.skippedPaths).toEqual(['/account/delete']);
          expect(outcome.warnings).toEqual([]);
        } finally {
          await site.close();
        }
      });

      it('is crawled where it lands, with no session, when no spec with auth covers the landing (control)', async () => {
        const site = await redirectSite();
        try {
          const outcome = await crawlFrom(site, '/', false);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about', '/account/delete', '/account/settings']);
          expect(cookieHits(site, '/account/delete')).toBe(0);
          expect(site.requests.some((q) => q.url === '/account/delete')).toBe(true);
          expect(outcome.skippedPaths).toBeUndefined();
        } finally {
          await site.close();
        }
      });

      it('as the start URL is an InfraError and no request carries the session', async () => {
        const site = await redirectSite();
        try {
          const err = await crawlFrom(site, '/go', true).catch((e: unknown) => e);
          expect(err).toBeInstanceOf(InfraError);
          expect((err as Error).message).toBe(
            `cannot crawl ${site.url}/go: it redirects to /account/delete, which a signed-in run never requests (logout and delete paths are skipped)`,
          );
          expect(cookieHits(site, '/account/delete')).toBe(0);
          expect(site.requests.some((q) => q.url === '/go')).toBe(true); // positive control: the start URL itself was probed
        } finally {
          await site.close();
        }
      });
    });

    describe('a link whose landing a spec with auth covers, and that the signed-in session redirects into a destructive path (R2, D304)', () => {
      const cookieHits = (site: TestServer, path: string) =>
        site.requests.filter((q) => q.url.split('?')[0] === path && String(q.headers.cookie ?? '').includes('sj_session')).length;
      /** `/go-settings` leads anonymous visitors to `/account/settings`; with the session cookie that page sends the visitor to `/account/logout`. */
      const signedRedirectSite = () =>
        startServer({
          routes: {
            '/': page('Home', '<a href="/go-settings">settings</a> <a href="/about">about</a>'),
            '/go-settings': respond.redirect('/account/settings'),
            '/account/settings': (req, res) => (String(req.headers.cookie ?? '').includes('sj_session') ? respond.redirect('/account/logout')(req, res) : page('Settings')(req, res)),
            '/account/logout': page('Logged out'),
            '/about': page('About'),
          },
        });
      const crawlWith = async (site: TestServer, withSpec: boolean) => {
        await fresh();
        const stateFile = join(root, 'state.json');
        await writeFile(stateFile, SIGNED_IN);
        const specs = withSpec ? [mkSpec('account', 'route: /account/[section]\nurl: /account/settings\npurpose: p\nauth: user\nstatus: approved')] : [];
        return executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, specs, crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser, auth: { storageStatePath: async () => stateFile } },
        );
      };

      it('is probed with the landing spec auth and stopped: the session never reaches /account/logout, the page is not visited, and the path is on the safety list', async () => {
        const site = await signedRedirectSite();
        try {
          const outcome = await crawlWith(site, true);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']);
          expect(cookieHits(site, '/account/settings')).toBeGreaterThan(0); // positive control: the landing was asked with the session
          expect(cookieHits(site, '/account/logout')).toBe(0);
          expect(site.requests.some((q) => q.url === '/account/logout')).toBe(false);
          expect(outcome.skippedPaths).toEqual(['/account/logout']);
        } finally {
          await site.close();
        }
      });

      it('is visited where it lands, with no session, when no spec with auth covers the landing (control)', async () => {
        const site = await signedRedirectSite();
        try {
          const outcome = await crawlWith(site, false);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about', '/account/settings']);
          expect(cookieHits(site, '/account/settings')).toBe(0);
          expect(outcome.skippedPaths).toBeUndefined();
        } finally {
          await site.close();
        }
      });
    });

    // The re-probe of R2 sends the landing spec's session to the landing, so it must come after the checks that refuse a
    // landing, and a re-probe that cannot finish must refuse as the first probe does (B4, B5).
    describe('the re-probe of a landing that a spec with auth covers (B4, B5)', () => {
      const cookieHits = (site: TestServer, path: string) =>
        site.requests.filter((q) => q.url.split('?')[0] === path && String(q.headers.cookie ?? '').includes('sj_session')).length;
      const hits = (site: TestServer, path: string) => site.requests.filter((q) => q.url.split('?')[0] === path).length;
      /** `/go` leads anonymous visitors to `/admin/reset-db`, a path of the spec's route that `crawl.exclude` may name. */
      const adminSite = () =>
        startServer({
          routes: {
            '/': page('Home', '<a href="/go">go</a> <a href="/about">about</a>'),
            '/go': respond.redirect('/admin/reset-db'),
            '/admin/reset-db': page('Reset'),
            '/about': page('About'),
          },
        });
      /** `/go-long` leads to `/account/long`: anonymous it is a page, with the session it is seven redirects away from `/account/logout`. */
      const chainSite = () =>
        startServer({
          routes: {
            '/': page('Home', '<a href="/go-long">long</a> <a href="/about">about</a>'),
            '/go-long': respond.redirect('/account/long'),
            '/account/long': (req, res) => (String(req.headers.cookie ?? '').includes('sj_session') ? respond.redirect('/c1')(req, res) : page('Long')(req, res)),
            ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/c${i + 1}`, respond.redirect(i === 5 ? '/account/logout' : `/c${i + 2}`)])),
            '/account/logout': page('Logged out'),
            '/about': page('About'),
          },
        });
      const crawlSpec = async (site: TestServer, spec: { route: string; url: string }, startPath: string, excludes: string[] = []) => {
        await fresh();
        const stateFile = join(root, 'state.json');
        await writeFile(stateFile, SIGNED_IN);
        const specs = [mkSpec('guarded', `route: ${spec.route}\nurl: ${spec.url}\npurpose: p\nauth: user\nstatus: approved`)];
        return executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, specs, crawl: { startURL: `${site.url}${startPath}`, maxPages: 10, excludes, viewports: [1440] } }),
          { checks: [], log: silentLogger, browser, auth: { storageStatePath: async () => stateFile } },
        );
      };
      const ADMIN = { route: '/admin/[page]', url: '/admin/reset-db' };
      const ACCOUNT = { route: '/account/[section]', url: '/account/long' };

      it('an excluded landing is not asked with the session: the cookie never reaches it, and it is named as excluded', async () => {
        const site = await adminSite();
        try {
          const outcome = await crawlSpec(site, ADMIN, '/', ['/admin/reset*']);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']);
          expect(hits(site, '/go')).toBeGreaterThan(0); // positive control: the link was asked
          expect(cookieHits(site, '/admin/reset-db')).toBe(0);
          expect(outcome.excludedPaths).toEqual(['/admin/reset-db']);
        } finally {
          await site.close();
        }
      });

      it('the same landing, not excluded, is asked with the session and visited (control for the row above)', async () => {
        const site = await adminSite();
        try {
          const outcome = await crawlSpec(site, ADMIN, '/');
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about', '/admin/reset-db']);
          expect(cookieHits(site, '/admin/reset-db')).toBeGreaterThan(0);
          expect(outcome.excludedPaths).toBeUndefined();
        } finally {
          await site.close();
        }
      });

      it('a start URL whose landing is excluded is an InfraError and its landing is never asked with the session', async () => {
        const site = await adminSite();
        try {
          const err = await crawlSpec(site, ADMIN, '/go', ['/admin/reset*']).catch((e: unknown) => e);
          expect(err).toBeInstanceOf(InfraError);
          expect((err as Error).message).toBe(
            `cannot crawl ${site.url}/go: it lands on /admin/reset-db, which is excluded (a built-in exclude or crawl.exclude), so no page would be visited`,
          );
          expect(hits(site, '/go')).toBeGreaterThan(0);
          expect(cookieHits(site, '/admin/reset-db')).toBe(0);
        } finally {
          await site.close();
        }
      });

      it('a re-probe that cannot finish (seven redirects with the session) does not admit the link, and the session never reaches /account/logout', async () => {
        const site = await chainSite();
        try {
          const outcome = await crawlSpec(site, ACCOUNT, '/');
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']);
          expect(cookieHits(site, '/account/long')).toBeGreaterThan(0); // positive control: the landing was asked with the session
          expect(cookieHits(site, '/c5')).toBeGreaterThan(0);
          expect(hits(site, '/c6')).toBe(0);
          expect(hits(site, '/account/logout')).toBe(0);
        } finally {
          await site.close();
        }
      });

      it('a start URL whose re-probe cannot finish is an InfraError that says why', async () => {
        const site = await chainSite();
        try {
          const err = await crawlSpec(site, ACCOUNT, '/go-long').catch((e: unknown) => e);
          expect(err).toBeInstanceOf(InfraError);
          expect((err as Error).message).toBe(
            `cannot crawl ${site.url}/go-long: asked with its own sign-in, /account/long cannot be followed to its end (too many redirects (more than 5) from ${site.url}/account/long)`,
          );
          expect(hits(site, '/account/logout')).toBe(0);
        } finally {
          await site.close();
        }
      });

      // F13: the landing is a path the server chose, so the message that names it masks it like every other admission message
      it('a start URL whose re-probe cannot finish names the landing masked: a token in its path is not printed', async () => {
        const token = randomUUID();
        const site = await startServer({
          routes: {
            '/go-long': respond.redirect(`/account/long/${token}`),
            [`/account/long/${token}`]: (req, res) =>
              String(req.headers.cookie ?? '').includes('sj_session') ? respond.redirect('/c1')(req, res) : page('Long')(req, res),
            ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/c${i + 1}`, respond.redirect(i === 5 ? '/account/logout' : `/c${i + 2}`)])),
            '/account/logout': page('Logged out'),
          },
        });
        try {
          const err = await crawlSpec(site, { route: '/account/long/[token]', url: `/account/long/${token}` }, '/go-long').catch((e: unknown) => e);
          expect(err).toBeInstanceOf(InfraError);
          expect((err as Error).message).toBe(
            `cannot crawl ${site.url}/go-long: asked with its own sign-in, /account/long/REDACTED cannot be followed to its end (too many redirects (more than 5) from ${site.url}/account/long/REDACTED)`,
          );
          expect((err as Error).message).not.toContain(token);
          expect(hits(site, '/account/logout')).toBe(0);
        } finally {
          await site.close();
        }
      });

      it('a start URL whose re-probe is stopped before a destructive hop is an InfraError that names it', async () => {
        const site = await startServer({
          routes: {
            '/go-settings': respond.redirect('/account/settings'),
            '/account/settings': (req, res) => (String(req.headers.cookie ?? '').includes('sj_session') ? respond.redirect('/account/logout')(req, res) : page('Settings')(req, res)),
            '/account/logout': page('Logged out'),
          },
        });
        try {
          const err = await crawlSpec(site, { route: '/account/[section]', url: '/account/settings' }, '/go-settings').catch((e: unknown) => e);
          expect(err).toBeInstanceOf(InfraError);
          expect((err as Error).message).toBe(`cannot crawl ${site.url}/go-settings: it redirects to /account/logout, which a signed-in run never requests (logout and delete paths are skipped)`);
          expect(hits(site, '/account/settings')).toBeGreaterThan(0);
          expect(hits(site, '/account/logout')).toBe(0);
        } finally {
          await site.close();
        }
      });
    });

    // An exclude glob is the user's never-visit list: a probe that carries the session stops before an excluded hop as it
    // does before a destructive one, whether the hop is the landing (F1, also for the first probe) or in the middle of a
    // chain (F2). A probe with no credentials keeps its 0.2 requests (D352).
  });
});
