// A crawl that carries a sign-in (`crawl.auth`) and loses it must not pass: the pages behind it were not checked.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildReport, executeRun, silentLogger, type Report, type ReportMeta, type RunPlan } from '@smokejumper/core';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { failedRequests } from '../src/index';

const html = (title: string, body = '') =>
  respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`);
const links = (...paths: string[]) => paths.map((p) => `<a href="${p}">${p}</a>`).join(' ');

type Refusal = 'login' | '401' | '403';
const refused: Record<Refusal, RouteHandler> = {
  login: respond.redirect('/login'),
  '401': respond.html('<!doctype html><title>no</title><h1>Unauthorized</h1>', 401),
  '403': respond.html('<!doctype html><title>no</title><h1>Forbidden</h1>', 403),
};

/** `/` links to `/a`, `/a` to `/b`: the session ends right after `/a` was loaded, and `/b` then refuses it. */
function sessionEnds(answer: Refusal): Promise<TestServer> {
  let alive = true;
  return startServer({
    routes: {
      '/': html('Home', links('/a')),
      '/a': (req, res) => {
        if (req.method === 'GET') alive = false;
        html('A', links('/b'))(req, res);
      },
      '/b': (req, res) => (alive ? html('B')(req, res) : refused[answer](req, res)),
      '/login': html('Login'),
    },
  });
}

/** A public start page whose links are all behind a sign-in that never worked. */
const neverSignedIn = (answer: Refusal, header = ''): Promise<TestServer> =>
  startServer({ routes: { '/': html('Home', `${header}${links('/a', '/b')}`), '/a': refused[answer], '/b': refused[answer], '/login': html('Login') } });

const reportMeta = (baseURL: string): ReportMeta => ({ toolVersion: '0.0.0', runId: 'run-1', mode: 'crawl', baseURL, devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 });

describe('a crawl that carries a sign-in', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser.close();
  });

  async function crawl(site: TestServer, over: { signedIn?: boolean; exclude?: string[]; specs?: Spec[] } = {}): Promise<Report> {
    const root = await makeTempDir('sj-crawl-sign-in-');
    const state = join(root, 'user.json');
    await writeFile(state, JSON.stringify({ cookies: [{ name: 'sid', value: 'stale', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
    const exclude = over.exclude ?? [];
    const plan: RunPlan = {
      mode: 'crawl',
      baseURL: site.url,
      targets: [],
      specs: over.specs ?? [],
      excludes: exclude,
      ...(exclude.length ? { leftOut: exclude } : {}),
      crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440], ...(over.signedIn === false ? {} : { auth: 'user' }) },
      concurrency: 2,
      devServer: false,
      runDir: root,
      deadline: Date.now() + 60_000,
    };
    const outcome = await executeRun(plan, { checks: [failedRequests], log: silentLogger, browser, auth: { storageStatePath: async () => state } });
    return buildReport(outcome, reportMeta(site.url), { baseline: null, specs: over.specs ?? [] });
  }

  const gatingOf = (report: Report) => report.findings.filter((f) => f.gating).map((f) => [f.source, f.route, f.message.split(' and not checked')[0]]);
  const loginWall = (route: string) => ['page', route, 'Page was redirected to the login page (/login)'];

  async function withSite(starting: Promise<TestServer>, run: (site: TestServer) => Promise<void>): Promise<void> {
    const site = await starting;
    try {
      await run(site);
    } finally {
      await site.close();
    }
  }

  it('gates a page that the session no longer reaches when the app sends it to the login page mid-crawl', async () => {
    await withSite(sessionEnds('login'), async (site) => {
      const report = await crawl(site);
      expect([report.summary.exitCode, gatingOf(report)]).toEqual([1, [loginWall('/b')]]);
    });
  });

  it.each(['401', '403'] as const)('gates a link that answers %s to the signed-in probe mid-crawl', async (status) => {
    await withSite(sessionEnds(status), async (site) => {
      const report = await crawl(site);
      expect([report.summary.exitCode, gatingOf(report)]).toEqual([1, [['failed-requests', '/b', `GET /b returned ${status} (document)`]]]);
    });
  });

  it('gates every walled page when the saved sign-in never worked and the app redirects', async () => {
    await withSite(neverSignedIn('login'), async (site) => {
      const report = await crawl(site);
      expect([report.summary.exitCode, gatingOf(report)]).toEqual([1, [loginWall('/a'), loginWall('/b')]]);
      expect(report.warnings).toEqual([]);
    });
  });

  it('gates every walled page when the saved sign-in never worked and the app answers 401', async () => {
    await withSite(neverSignedIn('401'), async (site) => {
      const report = await crawl(site);
      expect(report.summary.exitCode).toBe(1);
      expect(report.pages.map((p) => [p.route, p.status])).toEqual([['/', 200], ['/a', 401], ['/b', 401]]);
    });
  });

  it('gates although an exclude glob names the login page', async () => {
    await withSite(neverSignedIn('login'), async (site) => {
      const report = await crawl(site, { exclude: ['/login'] });
      expect([report.summary.exitCode, gatingOf(report)]).toEqual([1, [loginWall('/a'), loginWall('/b')]]);
      // and no link is named as not visited for the excluded path
      expect(report.warnings).toEqual([]);
    });
  });

  it.each(['login', '401'] as const)('keeps a walled link out of the findings in a crawl without a sign-in, when the app answers %s (D201)', async (answer) => {
    await withSite(neverSignedIn(answer), async (site) => {
      const report = await crawl(site, { signedIn: false });
      expect([report.summary.exitCode, gatingOf(report)]).toEqual([0, []]);
    });
  });

  /** `/dash` answers `status`; the spec of it signs in when `auth` is set. */
  const dash = (status: number): Promise<TestServer> => startServer({ routes: { '/': html('Home', links('/dash')), '/dash': respond.html('<!doctype html><title>d</title><h1>Dash</h1>', status) } });
  const dashSpec = (auth: boolean): Spec => parseSpec(`---\nroute: /dash\npurpose: p\nstatus: approved\n${auth ? 'auth: user\n' : ''}---\n`, '/r/dash.md', '/r').spec;

  it.each([401, 403])('gates a page whose spec signs in when the app answers %s, in a crawl without a sign-in of its own', async (status) => {
    await withSite(dash(status), async (site) => {
      const report = await crawl(site, { signedIn: false, specs: [dashSpec(true)] });
      expect([report.summary.exitCode, gatingOf(report)]).toEqual([1, [['failed-requests', '/dash', `GET /dash returned ${status} (document)`]]]);
    });
  });

  it('leaves a 401 link out of the findings when its spec does not sign in either (D201)', async () => {
    await withSite(dash(401), async (site) => {
      const report = await crawl(site, { signedIn: false, specs: [dashSpec(false)] });
      expect([report.summary.exitCode, gatingOf(report), report.pages.map((p) => p.route)]).toEqual([0, [], ['/']]);
    });
  });

  it('passes a page whose spec signs in when the app takes the sign-in', async () => {
    await withSite(dash(200), async (site) => {
      const report = await crawl(site, { signedIn: false, specs: [dashSpec(true)] });
      expect([report.summary.exitCode, report.pages.map((p) => p.route)]).toEqual([0, ['/', '/dash']]);
    });
  });

  describe('that is sent away from the pages it asks for', () => {
    let idp: TestServer;
    beforeAll(async () => {
      idp = await startServer({ routes: { '/authorize': html('Sign in') } });
    });
    afterAll(async () => {
      await idp.close();
    });

    /** `/` links to `paths`; each path of `moved` redirects to its value, and `IDP` is the other origin's sign-in page. */
    function site(paths: string[], moved: Record<string, string>): Promise<TestServer> {
      const redirects = Object.entries(moved).map(([from, to]) => [from, respond.redirect(to.replace('IDP', `${idp.url}/authorize?state=s3cret`))]);
      return startServer({ routes: { '/': html('Home', links(...paths)), '/open': html('Open'), '/docs': html('Docs'), '/session/new': html('Sign in'), ...Object.fromEntries(redirects) } });
    }

    const LOST = (n: number) =>
      `signed-in crawl: all ${n} links it followed were sent to another origin, such as ${idp.url}/authorize, so no linked page was checked and the crawl is incomplete; the sign-in may be lost`;
    const trailWarnings = (report: Report) => report.warnings.filter((w) => w.startsWith('signed-in crawl:'));
    const startPage = (report: Report) => report.pages.find((p) => p.route === '/')!;

    it.each([
      ['two walled links', ['/a', '/b']],
      ['two walled links and a link back to the start page', ['/', '/a', '/b']],
    ])('is incomplete and says the sign-in may be lost, with %s', async (_name, paths) => {
      await withSite(site(paths, { '/a': 'IDP', '/b': 'IDP' }), async (app) => {
        const report = await crawl(app);
        expect([report.summary.exitCode, gatingOf(report), startPage(report).incomplete, startPage(report).unfinished]).toEqual([3, [], ['sign-in'], ['links']]);
        expect(trailWarnings(report)).toEqual([LOST(2)]);
      });
    });

    it('is incomplete when the start page had moved and links to where it moved', async () => {
      const app = await startServer({
        routes: { '/': respond.redirect('/home'), '/home': html('Home', links('/home', '/a', '/b')), '/a': respond.redirect(`${idp.url}/authorize`), '/b': respond.redirect(`${idp.url}/authorize`) },
      });
      await withSite(Promise.resolve(app), async () => {
        const report = await crawl(app);
        expect([report.summary.exitCode, report.pages.find((p) => p.route === '/home')!.incomplete]).toEqual([3, ['sign-in']]);
      });
    });

    it('says nothing of two links that end on two addresses that are masked to one (control)', async () => {
      const [one, two] = ['/u/0123456789abcdef', '/u/fedcba9876543210'] as const;
      const app = await startServer({ routes: { '/': html('Home', links('/a', '/b')), '/a': respond.redirect(one), '/b': respond.redirect(two), [one]: html('One'), [two]: html('Two') } });
      await withSite(Promise.resolve(app), async () => {
        const report = await crawl(app);
        expect([report.pages.length, trailWarnings(report)]).toEqual([3, []]);
      });
    });

    it('is incomplete also when a draft spec covers the start page', async () => {
      const draft = parseSpec('---\nroute: /\npurpose: p\nstatus: draft\n---\n', '/r/home.md', '/r').spec;
      await withSite(site(['/a', '/b'], { '/a': 'IDP', '/b': 'IDP' }), async (app) => {
        const report = await crawl(app, { specs: [draft] });
        expect([report.summary.exitCode, startPage(report).incomplete]).toEqual([3, ['sign-in']]);
      });
    });

    it.each([
      ['there is one link only', ['/a'], { '/a': 'IDP' }],
      ['one linked page is checked', ['/a', '/open'], { '/a': 'IDP' }],
    ])('passes without a word of the sign-in when %s (control)', async (_name, paths, moved) => {
      await withSite(site(paths, moved as Record<string, string>), async (app) => {
        const report = await crawl(app);
        expect([report.summary.exitCode, startPage(report).incomplete, trailWarnings(report)]).toEqual([0, undefined, []]);
      });
    });

    it('passes a crawl without a sign-in whose links all leave the site (control)', async () => {
      await withSite(site(['/a', '/b'], { '/a': 'IDP', '/b': 'IDP' }), async (app) => {
        const report = await crawl(app, { signedIn: false });
        expect([report.summary.exitCode, startPage(report).incomplete, trailWarnings(report)]).toEqual([0, undefined, []]);
      });
    });

    it('warns once, and passes, when two links of several end on one address of another origin', async () => {
      await withSite(site(['/a', '/b', '/open'], { '/a': 'IDP', '/b': 'IDP' }), async (app) => {
        const report = await crawl(app);
        expect(report.summary.exitCode).toBe(0);
        expect(trailWarnings(report)).toEqual([
          `signed-in crawl: 2 links were sent to ${idp.url}/authorize, on another origin, so the pages behind them were not checked; if that is where you sign in, the saved sign-in may be lost (loginPaths covers sign-in pages of this origin only)`,
        ]);
      });
    });

    it('warns once, and passes, when two links end on one path that no link names', async () => {
      await withSite(site(['/a', '/b'], { '/a': '/session/new', '/b': '/session/new' }), async (app) => {
        const report = await crawl(app);
        expect(report.summary.exitCode).toBe(0);
        expect(trailWarnings(report)).toEqual([
          'signed-in crawl: 2 links were sent to /session/new, which no link names; if that is a sign-in page, the pages behind them were not checked: add its path to loginPaths, so that such a link fails the run',
        ]);
      });
    });

    it.each([
      ['a path that a link names', ['/old-a', '/old-b', '/docs'], '/docs'],
      ['the start page', ['/old-a', '/old-b'], '/'],
    ])('says nothing of old links that are redirected to %s (control)', async (_name, paths, to) => {
      await withSite(site(paths, { '/old-a': to, '/old-b': to }), async (app) => {
        const report = await crawl(app);
        expect([report.summary.exitCode, trailWarnings(report)]).toEqual([0, []]);
      });
    });
  });

  it('finds no problem in a link to the login page itself, under its own path or one that redirects to it', async () => {
    const routes = {
      '/': html('Home', links('/login', '/signin')),
      '/signin': respond.redirect('/login'),
      '/login': html('Login'),
    };
    await withSite(startServer({ routes }), async (site) => {
      const report = await crawl(site);
      expect([report.summary.exitCode, gatingOf(report)]).toEqual([0, []]);
      expect(report.pages.map((p) => p.route)).toEqual(['/', '/login']);
    });
  });
});
