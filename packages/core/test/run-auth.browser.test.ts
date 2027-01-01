import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveConfig, ConfigError, type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { createAuthStates, executeRun, RunInterruptedError, silentLogger, type CheckPlugin, type FlowExecutor, type FlowResult, type RawFinding, type RunOutcome, type RunPlan } from '../src/index';
import { page, startRunServers, mkSpecIn, basePlanOf, freshRunDir } from './run-harness';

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

  it('auth: the storage-state cookie reaches the page', async () => {
    await fresh();
    const stateFile = join(root, '.auth', 'user.json');
    await mkdir(join(root, '.auth'), { recursive: true });
    await writeFile(
      stateFile,
      JSON.stringify({ cookies: [{ name: 'session', value: 'test-user', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }),
    );
    const config = resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
    const spec = mkSpec('who', 'route: /whoami\npurpose: p\nauth: user\nstatus: approved');
    server.requests.length = 0;
    await executeRun(basePlan({ targets: [{ spec, url: '/whoami', viewports: [1440], flowViewport: null }] }), {
      checks: [],
      log: silentLogger,
      browser,
      auth: createAuthStates(config, { browser, baseURL: server.url }),
    });
    expect(server.requests.find((q) => q.url === '/whoami')?.headers.cookie).toContain('session=test-user');
  });

  describe('crawl.auth: one saved sign-in for every crawled page', () => {
    let gated: TestServer;
    /** The cookie header each path saw, per request, in order. */
    const seen = new Map<string, string[]>();
    const record = (path: string, req: { headers: { cookie?: string } }) => {
      seen.set(path, [...(seen.get(path) ?? []), req.headers.cookie ?? '']);
    };
    /** A page that only a request with a `sid` cookie of 1 or admin gets; everything else is sent to /login. */
    const behindLogin = (path: string, title: string, body = ''): RouteHandler => (req, res) => {
      record(path, req);
      const cookie = req.headers.cookie ?? '';
      if (/(^|;\s*)sid=(1|admin)(;|$)/.test(cookie)) return page(title, body)(req, res);
      return respond.redirect('/login')(req, res);
    };

    beforeAll(async () => {
      gated = await startServer({
        routes: {
          '/': behindLogin('/', 'Home', '<a href="/inside">inside</a> <a href="/spa">spa</a> <a href="/account/delete">delete my account</a>'),
          '/inside': behindLogin('/inside', 'Inside'),
          '/account/delete': behindLogin('/account/delete', 'Delete account'),
          '/bye': (req, res) => {
            record('/bye', req);
            return respond.redirect('/account/delete')(req, res);
          },
          // a single-page app's own canonical client redirect: the document stays, the address changes after load
          '/spa': behindLogin('/spa', 'Spa', '<script>history.replaceState(null, "", "/inside/profile");</script>'),
          '/login': page('Login'),
        },
      });
    });
    afterAll(async () => {
      await gated.close();
    });

    const cookieState = (sid: string) =>
      JSON.stringify({ cookies: [{ name: 'sid', value: sid, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] });

    /** Auth states `user` (sid=1) and `admin` (sid=admin), or `user` with `userSid`. */
    const withStates = async (userSid = '1') => {
      await fresh();
      await mkdir(join(root, '.auth'), { recursive: true });
      await writeFile(join(root, '.auth', 'user.json'), cookieState(userSid));
      await writeFile(join(root, '.auth', 'admin.json'), cookieState('admin'));
      seen.clear();
      const config = resolveConfig(
        { baseURL: gated.url, auth: { user: { storageState: '.auth/user.json' }, admin: { storageState: '.auth/admin.json' } } },
        root,
        null,
      );
      return createAuthStates(config, { browser, baseURL: gated.url });
    };

    const crawlPlan = (over: { auth?: string; specs?: Spec[]; start?: string } = {}): RunPlan =>
      basePlan({
        mode: 'crawl',
        baseURL: gated.url,
        specs: over.specs ?? [],
        crawl: { startURL: `${gated.url}${over.start ?? '/'}`, maxPages: 50, excludes: [], viewports: [1440], ...(over.auth !== undefined ? { auth: over.auth } : {}) },
      });

    const pageFindings = (o: RunOutcome) => o.findings.filter((f) => f.checkId === 'page').map((f) => [new URL(f.url).pathname, f.target]);

    it('crawls every page signed in with crawl.auth, reports no page finding and names the sign-in in the outcome', async () => {
      const auth = await withStates();
      const outcome = await executeRun(crawlPlan({ auth: 'user' }), { checks: [], log: silentLogger, browser, auth });
      expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/inside', '/spa']);
      expect(pageFindings(outcome)).toEqual([]);
      expect(outcome.crawlAuth).toBe('user');
      // the one note is the single-page route's own address change, which is no finding
      expect(outcome.warnings).toEqual(['/spa@1440: landed on /inside/profile instead of /spa; checked where it landed']);
      const insideCookies = seen.get('/inside') ?? [];
      expect(insideCookies.length).toBeGreaterThan(0);
      expect(insideCookies.every((c) => c.includes('sid=1'))).toBe(true);
    });

    it('a crawl signed in with crawl.auth never requests a delete path, and the outcome names it as skipped', async () => {
      const auth = await withStates();
      const outcome = await executeRun(crawlPlan({ auth: 'user' }), { checks: [], log: silentLogger, browser, auth });
      expect(seen.has('/account/delete')).toBe(false);
      expect(outcome.skippedPaths).toEqual(['/account/delete']);
    });

    it('a crawl signed in with crawl.auth refuses a start URL that is a delete path, before any request to it', async () => {
      const auth = await withStates();
      await expect(executeRun(crawlPlan({ auth: 'user', start: '/account/delete' }), { checks: [], log: silentLogger, browser, auth })).rejects.toThrow(
        /is a logout or delete path, which a signed-in run never requests/,
      );
      expect(seen.has('/account/delete')).toBe(false);
    });

    it('a crawl signed in with crawl.auth refuses a start URL that redirects into a delete path', async () => {
      const auth = await withStates();
      await expect(executeRun(crawlPlan({ auth: 'user', start: '/bye' }), { checks: [], log: silentLogger, browser, auth })).rejects.toThrow(
        /which a signed-in run never requests/,
      );
      expect(seen.has('/account/delete')).toBe(false);
    });

    it('the same crawl without crawl.auth is sent to the login page, one page finding (positive control)', async () => {
      const auth = await withStates();
      const outcome = await executeRun(crawlPlan(), { checks: [], log: silentLogger, browser, auth });
      expect(pageFindings(outcome)).toEqual([['/', 'redirected-to-login']]);
      expect(outcome.crawlAuth).toBeUndefined();
    });

    it('a spec with its own auth wins over crawl.auth for its path', async () => {
      const auth = await withStates();
      const spec = mkSpec('inside', 'route: /inside\npurpose: p\nauth: admin\nstatus: approved');
      await executeRun(crawlPlan({ auth: 'user', specs: [spec] }), { checks: [], log: silentLogger, browser, auth });
      const insideCookies = seen.get('/inside') ?? [];
      expect(insideCookies.some((c) => c.includes('sid=admin'))).toBe(true);
      expect(insideCookies.some((c) => c.includes('sid=1'))).toBe(false);
      const homeCookies = seen.get('/') ?? [];
      expect(homeCookies.length).toBeGreaterThan(0);
      expect(homeCookies.every((c) => c.includes('sid=1'))).toBe(true);
    });

    it('a crawled page with no spec that changes its own address after load is not a finding under crawl.auth', async () => {
      const auth = await withStates();
      const outcome = await executeRun(crawlPlan({ auth: 'user' }), { checks: [], log: silentLogger, browser, auth });
      expect(outcome.pages.map((p) => new URL(p.url).pathname)).toContain('/spa');
      expect(pageFindings(outcome)).toEqual([]);
    });

    it('the same page under a spec with auth is still redirected-elsewhere (positive control)', async () => {
      const auth = await withStates();
      const spec = mkSpec('spa', 'route: /spa\npurpose: p\nauth: user\nstatus: approved');
      const outcome = await executeRun(crawlPlan({ auth: 'user', specs: [spec] }), { checks: [], log: silentLogger, browser, auth });
      expect(pageFindings(outcome)).toEqual([['/spa', 'redirected-elsewhere']]);
    });

    // a single-page app answers 200 for every page, and its script sends the visitor to the login page
    it.each([
      ['leaves out a page whose script goes to a login on another origin', true, []],
      ['reports it when nothing was withheld (control)', false, [['/inside', 'redirected-offsite']]],
    ])('a crawl whose sign-in was withheld %s', async (_what, isWithheld, findings) => {
      const provider = await startServer({ routes: { '/authorize': page('<h1>Sign in</h1>') } });
      const app = await startServer({
        routes: {
          '/': page("<h1>App</h1><a href='/inside'>Inside</a>"),
          '/inside': page(`<h1>Inside</h1><script>location.replace('${provider.url}/authorize?state=abc')</script>`),
        },
      });
      try {
        const withheld = isWithheld ? { withheld: { crawl: true, specs: [], all: [] } } : {};
        await fresh();
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: app.url, specs: [], crawl: { startURL: `${app.url}/`, maxPages: 50, excludes: [], viewports: [1440], ...withheld } }),
          { checks: [], log: silentLogger, browser },
        );
        expect(pageFindings(outcome)).toEqual(findings);
        const left = `/inside@1440: landed on ${provider.url}/authorize instead of /inside: it needs the sign-in that this run does not have; not checked`;
        expect(outcome.warnings.includes(left)).toBe(isWithheld);
      } finally {
        await Promise.all([app.close(), provider.close()]);
      }
    });

    it('a crawl whose sign-in was withheld checks the start page where its script lands, and no other page that lands there', async () => {
      const app = await startServer({
        routes: {
          '/': page("<h1>App</h1><a href='/open'>Open</a><a href='/inside'>Inside</a><script>history.replaceState({}, '', '/login')</script>"),
          '/open': page('<h1>Open</h1>'),
          '/inside': page("<h1>Inside</h1><script>history.replaceState({}, '', '/login')</script>"),
        },
      });
      try {
        const plan = (withheld?: { crawl: boolean; specs: Spec[]; all: Spec[] }): RunPlan =>
          basePlan({ mode: 'crawl', baseURL: app.url, specs: [], crawl: { startURL: `${app.url}/`, maxPages: 50, excludes: [], viewports: [1440], ...(withheld ? { withheld } : {}) } });

        await fresh();
        const outcome = await executeRun(plan({ crawl: true, specs: [], all: [] }), { checks: [], log: silentLogger, browser });

        expect(pageFindings(outcome)).toEqual([]);
        expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/open']);
        expect(outcome.warnings).toContain('/@1440: landed on /login instead of /; checked where it landed');
        expect(outcome.warnings).toContain('/inside@1440: landed on /login instead of /inside: it needs the sign-in that this run does not have; not checked');

        await fresh();
        const gated = await executeRun(plan(), { checks: [], log: silentLogger, browser });
        expect(pageFindings(gated)).toEqual([['/', 'redirected-to-login']]);
      } finally {
        await app.close();
      }
    });

    it('a crawl.auth sign-in the server rejects is a redirected-to-login finding (an expired sign-in is seen)', async () => {
      const auth = await withStates('0');
      const outcome = await executeRun(crawlPlan({ auth: 'user' }), { checks: [], log: silentLogger, browser, auth });
      expect(pageFindings(outcome)).toEqual([['/', 'redirected-to-login']]);
      expect(outcome.crawlAuth).toBe('user');
      expect((seen.get('/') ?? []).every((c) => c.includes('sid=0'))).toBe(true);
      expect(seen.get('/')?.length).toBeGreaterThan(0);
    });
  });

  describe('a spec with auth that is sent to the login page', () => {
    /** A saved login that /members no longer accepts, and a setup script that visits `setupRoute`. */
    const expiredLogin = async (setupRoute: string, opts: { setupSource?: string; flows?: boolean } = {}) => {
      await fresh();
      await mkdir(join(root, '.auth'), { recursive: true });
      await mkdir(join(root, 'smokejumper'), { recursive: true });
      await writeFile(
        join(root, '.auth', 'user.json'),
        JSON.stringify({ cookies: [{ name: 'members-session', value: 'stale', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }),
      );
      await writeFile(
        join(root, 'smokejumper', 'auth.setup.ts'),
        opts.setupSource ??
          `export default async ({ page, baseURL }: { page: { goto(u: string): Promise<unknown> }; baseURL: string }) => { await page.goto(baseURL + '${setupRoute}'); };\n`,
      );
      const config = resolveConfig(
        { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } } },
        root,
        null,
      );
      const flowCalls: string[] = [];
      const flows: FlowExecutor = {
        async run(_page, input): Promise<FlowResult> {
          flowCalls.push(input.flow.id);
          return { specId: input.spec.id, route: '/members', flowId: input.flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 };
        },
      };
      // flows only: no page job, so the first sign-in problem is met by the flows pass alone (no race with a page job's refresh)
      const spec = opts.flows
        ? mkSpec('members', 'route: /members\npurpose: p\nauth: user\nflows:\n  - id: buy\n    steps: [Click buy]\nstatus: approved')
        : mkSpec('members', 'route: /members\npurpose: p\nauth: user\nstatus: approved');
      const target = opts.flows
        ? { spec, url: '/members', viewports: [], flowViewport: 1440 }
        : { spec, url: '/members', viewports: [375, 768, 1440], flowViewport: null };
      server.requests.length = 0;
      const outcome = await executeRun(basePlan({ targets: [target] }), {
        checks: [],
        log: silentLogger,
        browser,
        ...(opts.flows ? { flows } : {}),
        auth: createAuthStates(config, { browser, baseURL: server.url }),
      });
      // the loads of the browser: the before-load probe of a signed-in pass asks each page once by hand with a HEAD first (F4)
      const hits = (path: string) => server.requests.filter((q) => q.url === path && q.method !== 'HEAD').length;
      return { outcome, hits, flowCalls };
    };

    it('re-runs the auth setup once, however many viewports hit the redirect, then gates', async () => {
      const { outcome, hits } = await expiredLogin('/setup-stale');
      expect(hits('/setup-stale')).toBe(1);
      expect(hits('/members')).toBe(6); // each of the three viewports: the first try and one retry
      const login = outcome.findings.filter((f) => f.checkId === 'page').sort((a, b) => a.viewport - b.viewport);
      expect(login.map((f) => [f.target, f.viewport, f.gating, f.severity])).toEqual([
        ['redirected-to-login', 375, true, 'high'],
        ['redirected-to-login', 768, true, 'high'],
        ['redirected-to-login', 1440, true, 'high'],
      ]);
      expect(login[0]!.message).toContain('redirected to the login page');
      expect(outcome.findings).toHaveLength(3);
      expect(outcome.warnings).toContain('auth state "user" looked expired (/members was sent to the login page); setup ran again');
    });

    it('passes without a finding when the re-run setup signs in again', async () => {
      const { outcome, hits } = await expiredLogin('/setup-fresh');
      expect(hits('/setup-fresh')).toBe(1);
      expect(outcome.findings).toEqual([]);
      expect(outcome.pages.map((p) => [p.viewport, p.status])).toEqual([[375, 200], [768, 200], [1440, 200]]);
    });

    it('a setup script that throws on refresh warns with its message and the page still gates', async () => {
      const { outcome, hits } = await expiredLogin('/unused', { setupSource: "export default async () => { throw new Error('idp is down'); };\n" });
      expect(hits('/members')).toBe(3); // no retry: there is no fresh state to try
      const byViewport = [...outcome.findings].sort((a, b) => a.viewport - b.viewport);
      expect(byViewport.map((f) => [f.checkId, f.target, f.viewport, f.gating])).toEqual([
        ['page', 'redirected-to-login', 375, true],
        ['page', 'redirected-to-login', 768, true],
        ['page', 'redirected-to-login', 1440, true],
      ]);
      expect(outcome.warnings).toContain('auth state "user" could not be refreshed: idp is down');
      expect(outcome.warnings.some((w) => w.includes('setup ran again'))).toBe(false);
    });

    // 2.3 #4: a setup script that cannot run is a config error (exit 2), the same whether the state file exists or not;
    // the refresh used to turn it into a warning and let every page gate.
    it('a setup script that is not a function is a config error that ends the run with its partial report, not a warning', async () => {
      const error = await expiredLogin('/unused', { setupSource: 'export const notTheDefault = 1;\n' }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(RunInterruptedError);
      const reason = (error as RunInterruptedError).reason;
      expect(reason).toBeInstanceOf(ConfigError);
      expect((reason as Error).message).toMatch(/must export a default async function/);
    });

    it('the flows pass signs in again once and runs its flows after a fresh sign-in', async () => {
      const { outcome, hits, flowCalls } = await expiredLogin('/setup-fresh', { flows: true });
      expect(hits('/setup-fresh')).toBe(1);
      expect(hits('/members')).toBe(2); // the first try and one retry
      expect(flowCalls).toEqual(['buy']);
      expect(outcome.findings).toEqual([]);
      expect(outcome.pages.map((p) => [p.kind, p.viewport, p.status])).toEqual([['flows', 1440, 200]]);
    });

    it('the flows pass runs no flow and gates when the sign-in is still stale after the re-run', async () => {
      const { outcome, hits, flowCalls } = await expiredLogin('/setup-stale', { flows: true });
      expect(hits('/setup-stale')).toBe(1);
      expect(hits('/members')).toBe(2);
      expect(flowCalls).toEqual([]);
      expect(outcome.findings.map((f) => [f.checkId, f.target, f.gating, f.specId])).toEqual([['page', 'redirected-to-login', true, 'members']]);
      expect(outcome.warnings).toContain('auth state "user" looked expired (/members was sent to the login page); setup ran again');
    });

    const SIGN_IN_AGAIN = '. Run smokejumper auth from-chrome user to sign in again.';
    const PLAIN_END = 'or refresh the saved one if it expired)';

    /** The `page` messages of /members when the saved state is stale and its entry names no setup script. */
    const staleWithoutSetup = async (frontmatter: string) => {
      await fresh();
      await mkdir(join(root, '.auth'), { recursive: true });
      await writeFile(join(root, '.auth', 'user.json'), JSON.stringify({ cookies: [], origins: [] }));
      const config = resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
      const spec = mkSpec('members', frontmatter);
      const outcome = await executeRun(basePlan({ targets: [{ spec, url: '/members', viewports: [375, 1440], flowViewport: null }] }), {
        checks: [],
        log: silentLogger,
        browser,
        auth: createAuthStates(config, { browser, baseURL: server.url }),
      });
      expect(outcome.findings.map((f) => f.target)).toEqual(['redirected-to-login', 'redirected-to-login']);
      return outcome.findings.map((f) => f.message);
    };

    it('a page of a spec whose state has no setup script and lands on the login page says how to sign in again', async () => {
      const messages = await staleWithoutSetup('route: /members\npurpose: p\nauth: user\nstatus: approved');
      expect(messages.map((m) => m.endsWith(`${PLAIN_END}${SIGN_IN_AGAIN}`))).toEqual([true, true]);
    });

    it('a spec without auth gets no such sentence', async () => {
      const messages = await staleWithoutSetup('route: /members\npurpose: p\nstatus: approved');
      expect(messages.map((m) => m.endsWith(PLAIN_END))).toEqual([true, true]);
    });

    it('a state with a setup script gets no such sentence (control)', async () => {
      const { outcome } = await expiredLogin('/setup-stale');
      expect(outcome.findings.map((f) => f.message.endsWith(PLAIN_END))).toEqual([true, true, true]);
    });
  });

  describe('a spec without auth that is sent to the login page (Review Focus 1)', () => {
    it('every such spec gates as redirected to the login page, never a pass, and no check runs on the login page', async () => {
      await fresh();
      const wall = await startServer({
        routes: { '/': respond.redirect('/login'), '/pricing': respond.redirect('/login'), '/login': page('Login') },
      });
      try {
        const seen: string[] = [];
        const recorder: CheckPlugin = {
          id: 'overflow',
          listener: false,
          create: (ctx) => ({
            async setup() {},
            async collect() {
              seen.push(new URL(ctx.url).pathname);
            },
            async evaluate(): Promise<RawFinding[]> {
              return [];
            },
          }),
        };
        const home = mkSpec('home', 'route: /\npurpose: p\nstatus: approved');
        const pricing = mkSpec('pricing', 'route: /pricing\npurpose: p\nstatus: approved');
        const outcome = await executeRun(
          basePlan({
            baseURL: wall.url,
            targets: [
              { spec: home, url: '/', viewports: [1440], flowViewport: null },
              { spec: pricing, url: '/pricing', viewports: [1440], flowViewport: null },
            ],
          }),
          { checks: [recorder], log: silentLogger, browser },
        );
        expect(seen).toEqual([]);
        expect(outcome.findings.map((f) => [f.route, f.checkId, f.target, f.gating]).sort()).toEqual([
          ['/', 'page', 'redirected-to-login', true],
          ['/pricing', 'page', 'redirected-to-login', true],
        ]);
      } finally {
        await wall.close();
      }
    });
  });

  describe('a run with an exclude glob over the sign-in page (D181 wins over D412)', () => {
    it('gates a spec with auth that is sent there, and leaves out only the spec without auth', async () => {
      await fresh();
      const site = await startServer({
        routes: {
          '/account': respond.redirect('/session/new'),
          '/promo': respond.redirect('/session/new'),
          '/session/new': page('Sign in'),
        },
      });
      try {
        const stateFile = join(root, 'user.json');
        await writeFile(stateFile, JSON.stringify({ cookies: [{ name: 'sid', value: 'stale', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
        const account = mkSpec('account', 'route: /account\npurpose: p\nauth: user\nstatus: approved');
        const promo = mkSpec('promo', 'route: /promo\npurpose: p\nstatus: approved');
        const targets = [account, promo].map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null }));
        const outcome = await executeRun(basePlan({ baseURL: site.url, targets, specs: [account, promo], leftOut: ['/session/**'] }), {
          checks: [],
          log: silentLogger,
          browser,
          auth: { storageStatePath: async () => stateFile },
        });
        expect(outcome.findings.map((f) => [f.route, f.checkId, f.target, f.gating])).toEqual([['/account', 'page', 'redirected-elsewhere', true]]);
        expect(outcome.warnings).toEqual(['route /promo redirects to the excluded path /session/new; not checked']);
      } finally {
        await site.close();
      }
    });
  });

  describe('crawl: a spec page that the link probe already saw redirected', () => {
    it('keeps a spec page that the probe saw sent to /login, so it gates; a link with no spec is still crawled where it lands', async () => {
      await fresh();
      await mkdir(join(root, '.auth'), { recursive: true });
      await writeFile(
        join(root, '.auth', 'user.json'),
        JSON.stringify({ cookies: [{ name: 'members-session', value: 'stale', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }),
      );
      const config = resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
      const site = await startServer({
        routes: {
          '/': page('Home', '<a href="/members">members</a> <a href="/other">other</a>'),
          '/members': respond.redirect('/login'),
          '/other': respond.redirect('/login'),
          '/login': page('Login'),
        },
      });
      try {
        const spec = mkSpec('members', 'route: /members\npurpose: p\nauth: user\nstatus: approved');
        const outcome = await executeRun(
          basePlan({
            mode: 'crawl',
            baseURL: site.url,
            specs: [spec],
            crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] },
          }),
          { checks: [], log: silentLogger, browser, auth: createAuthStates(config, { browser, baseURL: site.url }) },
        );
        expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/login', '/members']);
        expect(outcome.findings.map((f) => [f.route, f.checkId, f.target, f.gating])).toEqual([['/members', 'page', 'redirected-to-login', true]]);
        // cross-cutting 10 (b): the link with no spec is crawled as the login page, and the report says so, once, by path only
        expect(outcome.warnings).toEqual(['/other was redirected to the login page (/login); the crawl checked the login page, not the page behind it']);
      } finally {
        await site.close();
      }
    });

    // P16 (1): `classifyLanding` in `admit` had no `signedIn`, so a sign-in page that `loginPaths` does not know read as a
    // canonical redirect: the page was admitted as the sign-in page and its checks ran there (D181).
    describe('a spec with auth whose probe is sent to a sign-in path that loginPaths does not know (P16 1)', () => {
      const staleState = async () => {
        await fresh();
        await mkdir(join(root, '.auth'), { recursive: true });
        await writeFile(
          join(root, '.auth', 'user.json'),
          JSON.stringify({ cookies: [{ name: 'account-session', value: 'stale', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }),
        );
        return resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
      };

      it('keeps the spec page as requested so it gates redirected-elsewhere, and never crawls the sign-in page; a link with no spec is crawled where it lands', async () => {
        const config = await staleState();
        const site = await startServer({
          routes: {
            '/': page('Home', '<a href="/account">account</a> <a href="/other">other</a>'),
            '/account': respond.redirect('/sso/start'),
            '/sso/start': page('Sign in'),
            '/other': respond.redirect('/elsewhere'),
            '/elsewhere': page('Elsewhere'),
          },
        });
        try {
          const spec = mkSpec('account', 'route: /account\npurpose: p\nauth: user\nstatus: approved');
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: site.url, specs: [spec], crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser, auth: createAuthStates(config, { browser, baseURL: site.url }) },
          );
          expect(outcome.findings.map((f) => [f.route, f.checkId, f.target, f.gating])).toEqual([['/account', 'page', 'redirected-elsewhere', true]]);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/account', '/elsewhere']);
          expect(outcome.warnings).toEqual([]);
        } finally {
          await site.close();
        }
      });

      it('gives no finding for the same spec page when it does not redirect (positive control)', async () => {
        const config = await staleState();
        const site = await startServer({
          routes: { '/': page('Home', '<a href="/account">account</a>'), '/account': page('Account') },
        });
        try {
          const spec = mkSpec('account', 'route: /account\npurpose: p\nauth: user\nstatus: approved');
          const outcome = await executeRun(
            basePlan({ mode: 'crawl', baseURL: site.url, specs: [spec], crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
            { checks: [], log: silentLogger, browser, auth: createAuthStates(config, { browser, baseURL: site.url }) },
          );
          expect(outcome.findings).toEqual([]);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/account']);
          expect(outcome.warnings).toEqual([]);
        } finally {
          await site.close();
        }
      });
    });

    it('keeps a spec page that the probe saw sent to another origin, so it gates; a link with no spec only warns', async () => {
      await fresh();
      const site = await startServer({
        routes: {
          '/': page('Home', '<a href="/sso">sso</a> <a href="/out">out</a>'),
          '/sso': (req, res) => respond.redirect(`${other.url}/x`)(req, res),
          '/out': (req, res) => respond.redirect(`${other.url}/x?state=s3cr3t-state&nonce=n0nce`)(req, res),
        },
      });
      try {
        const spec = mkSpec('sso', 'route: /sso\npurpose: p\nstatus: approved');
        const outcome = await executeRun(
          basePlan({
            mode: 'crawl',
            baseURL: site.url,
            specs: [spec],
            crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] },
          }),
          { checks: [], log: silentLogger, browser },
        );
        expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/sso']);
        expect(outcome.findings.map((f) => [f.route, f.checkId, f.target, f.gating])).toEqual([['/sso', 'page', 'redirected-offsite', true]]);
        expect(outcome.warnings.some((w) => w.includes('cross-origin redirect') && w.includes('/out'))).toBe(true);
        // the landing URL is named by origin and path, never its query (final review A13)
        expect(outcome.warnings.filter((w) => w.includes('cross-origin redirect'))).toEqual([
          `cross-origin redirect from ${site.url}/out to ${other.url}/x; not visited`,
        ]);
      } finally {
        await site.close();
      }
    });

    it('a start URL that is sent to another site is an InfraError that names where it went, never 0 pages (D145)', async () => {
      await fresh();
      const site = await startServer({ routes: { '/': (req, res) => respond.redirect(`${other.url}/x`)(req, res) } });
      try {
        await expect(
          executeRun(basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }), {
            checks: [],
            log: silentLogger,
            browser,
          }),
        ).rejects.toThrow(new RegExp(`${site.url}/.*redirects to ${other.url}/x.*another site`));
      } finally {
        await site.close();
      }
    });
  });
});
