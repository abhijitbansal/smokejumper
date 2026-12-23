import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PERF, type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, InfraError, silentLogger, type CheckPlugin, type PerfContext, type RawFinding, type RunPlan } from '../src/index';
import { page, findingCheck, startLatchedServer, startRunServers, mkSpecIn, basePlanOf, freshRunDir } from './run-harness';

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

  it('crawl: follows links once, skips 404, logout, non-HTML; counts a same-origin redirect once; warns on a cross-origin redirect', async () => {
    await fresh();
    const outcome = await executeRun(
      basePlan({
        mode: 'crawl',
        crawl: { startURL: `${server.url}/`, maxPages: 50, excludes: [], viewports: [1440] },
      }),
      { checks: [], log: silentLogger, browser },
    );
    const paths = outcome.pages.map((p) => new URL(p.url).pathname + new URL(p.url).search).sort();
    expect(paths).toEqual(['/', '/a', '/a?x=1', '/b', '/c']);
    expect(outcome.pages.every((p) => p.status === 200)).toBe(true);
    expect(outcome.warnings.some((w) => w.includes('cross-origin redirect') && w.includes('/redir-cross'))).toBe(true);
    expect(other.requests.every((r) => r.headers['sec-fetch-dest'] !== 'document')).toBe(true);
    expect(outcome.pages.some((p) => p.url.includes('/logout') || p.url.includes('/missing') || p.url.includes('.pdf'))).toBe(false);
  });

  it('crawl: two URLs of one dynamic route get their own evidence files', async () => {
    await fresh();
    const dyn = mkSpec('p-id', 'route: /p/[id]\npurpose: p\nurl: /p/1\nstatus: approved');
    const outcome = await executeRun(
      basePlan({
        mode: 'crawl',
        specs: [dyn],
        crawl: { startURL: `${server.url}/dyn`, maxPages: 10, excludes: [], viewports: [375, 1440] },
      }),
      { checks: [findingCheck({ forPath: '/p/2' })], log: silentLogger, browser },
    );
    const shots = outcome.pages.filter((p) => p.route === '/p/[id]');
    expect(shots.map((p) => new URL(p.url).pathname).sort()).toEqual(['/p/1', '/p/1', '/p/2', '/p/2']);
    expect(new Set(shots.map((p) => p.screenshot)).size).toBe(4);
    expect(new Set(shots.map((p) => p.requestLog)).size).toBe(4);
    expect(shots.filter((p) => p.trace).map((p) => new URL(p.url).pathname)).toEqual(['/p/2', '/p/2']);
    expect(new Set(shots.filter((p) => p.trace).map((p) => p.trace)).size).toBe(2);
    for (const p of shots) expect(existsSync(join(root, p.screenshot!)), p.screenshot).toBe(true);
    expect(outcome.findings.map((f) => f.url)).toEqual([`${server.url}/p/2`, `${server.url}/p/2`]);
    expect(outcome.warnings).toEqual([]);
  });

  it('crawl: never probes a link to another origin (R6), while a same-origin link is probed (positive control)', async () => {
    await fresh();
    const foreign = await startServer({ routes: { '/x': page('Foreign') } });
    const home = await startServer({
      routes: {
        '/': page('Home', `<a href="${foreign.url}/x">foreign</a> <a href="/own">own</a>`),
        '/own': page('Own'),
      },
    });
    try {
      const outcome = await executeRun(
        basePlan({ mode: 'crawl', crawl: { startURL: `${home.url}/`, maxPages: 5, excludes: [], viewports: [1440] } }),
        { checks: [], log: silentLogger, browser },
      );
      expect(foreign.requests).toEqual([]);
      expect(home.requests.map((r) => r.url)).toContain('/own');
      expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/own']);
    } finally {
      await foreign.close();
      await home.close();
    }
  });

  it('crawl: a page that really lands on another origin has its links skipped, never probed, with a warning (R6); the same page on the crawl origin has its links probed', async () => {
    await fresh();
    const bPage = (links: string) => page('B landing', links);
    const other = await startServer({ routes: { '/landing': bPage('<a href="/b1">b1</a> <a href="/b2">b2</a>'), '/b1': page('b1'), '/b2': page('b2') } });
    const home = await startServer({
      routes: {
        '/': page('Home', '<a href="/hop">hop</a>'),
        // the link probe (an API request) sees a page; the browser navigation is sent to the other origin
        '/hop': (req, res) => {
          if (req.headers['sec-fetch-dest'] === 'document') {
            res.writeHead(302, { location: `${other.url}/landing` });
            res.end();
          } else {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('<!doctype html><title>hop</title><h1>hop</h1>');
          }
        },
      },
    });
    try {
      const outcome = await executeRun(
        basePlan({ mode: 'crawl', crawl: { startURL: `${home.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
        { checks: [], log: silentLogger, browser },
      );
      const paths = other.requests.map((r) => r.url);
      expect(paths).toContain('/landing'); // the browser followed the redirect, as a browser does
      expect(paths).not.toContain('/b1');
      expect(paths).not.toContain('/b2');
      // Task 2.3 (D141): the page that landed elsewhere gates as redirected-offsite and its links are never read
      expect(outcome.findings.map((f) => [f.checkId, f.target, f.route, f.gating])).toEqual([['page', 'redirected-offsite', '/hop', true]]);
      expect(outcome.pages.every((p) => new URL(p.url).origin === new URL(home.url).origin)).toBe(true);

      // positive control: served on the crawl origin, the same links are probed and visited
      other.requests.length = 0;
      const same = await startServer({ routes: { '/': page('Home', '<a href="/landing">l</a>'), '/landing': bPage('<a href="/b1">b1</a>'), '/b1': page('b1') } });
      try {
        const control = await executeRun(
          basePlan({ mode: 'crawl', crawl: { startURL: `${same.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
        expect(same.requests.map((r) => r.url)).toContain('/b1');
        expect(control.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/b1', '/landing']);
      } finally {
        await same.close();
      }
    } finally {
      await other.close();
      await home.close();
    }
  });

  it('crawl: a link ending in a slash is visited as written (a server may serve /dir/ and 404 /dir)', async () => {
    await fresh();
    const site = await startServer({
      routes: {
        '/': page('Home', '<a href="/dir/">dir</a>'),
        '/dir/': page('Dir'),
        '/dir': respond.status(404),
      },
    });
    try {
      const outcome = await executeRun(
        basePlan({ mode: 'crawl', crawl: { startURL: `${site.url}/`, maxPages: 5, excludes: [], viewports: [1440] } }),
        { checks: [], log: silentLogger, browser },
      );
      expect(outcome.pages.map((p) => [new URL(p.url).pathname, p.status]).sort()).toEqual([['/', 200], ['/dir/', 200]]);
      expect(site.requests.map((r) => r.url)).not.toContain('/dir');
    } finally {
      await site.close();
    }
  });

  it('crawl: respects maxPages and says so', async () => {
    await fresh();
    const outcome = await executeRun(
      basePlan({ mode: 'crawl', crawl: { startURL: `${server.url}/`, maxPages: 2, excludes: [], viewports: [1440] } }),
      { checks: [], log: silentLogger, browser },
    );
    expect(outcome.pages).toHaveLength(2);
    expect(outcome.warnings.some((w) => w.includes('page limit reached: checked 2 pages'))).toBe(true);
  });

  // D309: the page limit says how many more URLs it found, each URL once
  describe('crawl: the page limit counts what it left out', () => {
    const LIMIT_SENTENCE = (checked: number, more: number) =>
      `page limit reached: checked ${checked} pages and found at least ${more} more; raise it with --max-pages <n> (up to 1000)`;
    /** Six pages, each linking to all six (and, when asked, to a path the crawl never visits, and to a page twice with a hash). */
    const sixPages = async (extra = '') => {
      const links = [0, 1, 2, 3, 4, 5].map((i) => `<a href="/p${i}">p${i}</a> <a href="/p${i}#again">again</a>`).join(' ') + extra;
      const routes: Record<string, RouteHandler> = { '/logout': page('Out') };
      for (let i = 0; i < 6; i++) routes[`/p${i}`] = page(`P${i}`, links);
      return startServer({ routes });
    };
    const crawl = async (site: TestServer, over: { maxPages: number; excludes?: string[] }) => {
      await fresh();
      return executeRun(
        basePlan({
          mode: 'crawl',
          baseURL: site.url,
          crawl: { startURL: `${site.url}/p0`, maxPages: over.maxPages, excludes: over.excludes ?? [], viewports: [1440] },
        }),
        { checks: [], log: silentLogger, browser },
      );
    };

    it('a crawl stopped by the limit counts each unvisited URL once', async () => {
      const site = await sixPages();
      try {
        const outcome = await crawl(site, { maxPages: 2 });
        expect(outcome.pages).toHaveLength(2); // positive control: the limit was what stopped it
        expect(outcome.startRoute).toBe('/p0'); // the page the crawl was given
        expect(outcome.crawl).toEqual({ maxPages: 2, moreFound: 4 });
        expect(outcome.warnings).toContain(LIMIT_SENTENCE(2, 4));
      } finally {
        await site.close();
      }
    });

    it('a crawl that ends exactly at the limit found no more', async () => {
      const site = await sixPages();
      try {
        const outcome = await crawl(site, { maxPages: 6 });
        expect(outcome.pages).toHaveLength(6);
        expect(outcome.crawl).toEqual({ maxPages: 6, moreFound: 0 });
        expect(outcome.warnings.filter((w) => w.startsWith('page limit reached'))).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('an excluded or destructive link is not counted as found', async () => {
      const site = await sixPages('<a href="/logout">out</a>');
      try {
        const outcome = await crawl(site, { maxPages: 2, excludes: ['/p5'] });
        expect(outcome.pages).toHaveLength(2);
        expect(outcome.crawl!.moreFound).toBe(3); // p2, p3, p4: not p5 (excluded) and not /logout (built-in exclude)
      } finally {
        await site.close();
      }
    });

    it('a run that is not a crawl has no crawl field', async () => {
      await fresh();
      const spec = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const outcome = await executeRun(
        basePlan({ targets: [{ spec, url: '/a', viewports: [1440], flowViewport: null }] }),
        { checks: [], log: silentLogger, browser },
      );
      expect(outcome.pages.length).toBeGreaterThan(0);
      expect('crawl' in outcome).toBe(false);
    });
  });

  it('crawl: tests every viewport but reads links from the widest, and applies a matching spec route and config', async () => {
    await fresh();
    const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
    const outcome = await executeRun(
      basePlan({
        mode: 'crawl',
        specs: [a],
        crawl: { startURL: `${server.url}/a`, maxPages: 5, excludes: [], viewports: [375, 1440] },
      }),
      { checks: [findingCheck({ forPath: '/a' })], log: silentLogger, browser },
    );
    expect(outcome.pages.filter((p) => p.url === `${server.url}/a`).map((p) => p.viewport).sort((x, y) => x - y)).toEqual([375, 1440]);
    expect(outcome.pages.find((p) => p.url === `${server.url}/a`)).toMatchObject({ route: '/a', specId: 'a' });
    expect(outcome.findings[0]).toMatchObject({ specId: 'a', evidence: { specFile: 'specs/a.md' } });
  });

  describe('the app version of the first page (D347)', () => {
    const versioned = (title: string, version: string | null, body = '') =>
      respond.html(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${version === null ? '' : `<meta name="app-version" content="${version}">`}</head>` +
          `<body><main><h1>${title}</h1>${body}</main></body></html>`,
      );
    const crawlFrom = (site: TestServer, viewports: number[]) =>
      executeRun(basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}/`, maxPages: 5, excludes: [], viewports } }), {
        checks: [],
        log: silentLogger,
        browser,
      });

    it('a crawl takes the version of its start URL, at the first viewport', async () => {
      await fresh();
      const site = await startServer({ routes: { '/': versioned('Home', '1.0.0', '<a href="/a">a</a>'), '/a': versioned('A', '2.0.0') } });
      try {
        expect((await crawlFrom(site, [375, 1440])).appVersion).toEqual({ version: '1.0.0', source: 'meta' });
      } finally {
        await site.close();
      }
    });

    it('a crawl does not read a page after the first: a start URL with no version gives none, though a linked page has one', async () => {
      await fresh();
      const site = await startServer({ routes: { '/': versioned('Home', null, '<a href="/a">a</a>'), '/a': versioned('A', '2.0.0') } });
      try {
        const outcome = await crawlFrom(site, [1440]);
        expect(outcome.pages.map((p) => p.url).sort()).toEqual([`${site.url}/`, `${site.url}/a`]); // control: the second page was visited
        expect('appVersion' in outcome).toBe(false);
      } finally {
        await site.close();
      }
    });

    it('a run reads the first target only, and gives its version', async () => {
      await fresh();
      const site = await startServer({ routes: { '/one': versioned('One', '1.1.0'), '/two': versioned('Two', '2.2.2') } });
      try {
        const targets = ['one', 'two'].map((name) => ({ spec: mkSpec(name, `route: /${name}\npurpose: p\nstatus: approved`), url: `/${name}`, viewports: [1440], flowViewport: null }));
        const outcome = await executeRun(basePlan({ baseURL: site.url, targets }), { checks: [], log: silentLogger, browser });
        expect(outcome.appVersion).toEqual({ version: '1.1.0', source: 'meta' });
      } finally {
        await site.close();
      }
    });

    it('a run whose first target has no version gives none, though the second has one', async () => {
      await fresh();
      const site = await startServer({ routes: { '/one': versioned('One', null), '/two': versioned('Two', '2.2.2') } });
      try {
        const targets = ['one', 'two'].map((name) => ({ spec: mkSpec(name, `route: /${name}\npurpose: p\nstatus: approved`), url: `/${name}`, viewports: [1440], flowViewport: null }));
        const outcome = await executeRun(basePlan({ baseURL: site.url, targets }), { checks: [], log: silentLogger, browser });
        expect(outcome.pages).toHaveLength(2);
        expect('appVersion' in outcome).toBe(false);
      } finally {
        await site.close();
      }
    });
  });

  describe('what the page pass hands the perf check', () => {
    /** A `perf` check that only records the context it is given at collect time. */
    const perfSpy = () => {
      const seen: Array<{ viewport: number; perf: PerfContext | undefined; urls: string[] }> = [];
      const check: CheckPlugin = {
        id: 'perf',
        listener: false,
        create: (ctx) => ({
          async setup() {},
          async collect() {
            seen.push({ viewport: ctx.viewport.width, perf: ctx.perf, urls: (ctx.requests?.() ?? []).map((e) => e.url) });
          },
          async evaluate(): Promise<RawFinding[]> {
            return [];
          },
        }),
      };
      return { check, seen: () => [...seen].sort((x, y) => x.viewport - y.viewport) };
    };

    it('run mode: the default thresholds, widest only at the widest viewport, and the pass request log', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const { check, seen } = perfSpy();
      await executeRun(basePlan({ targets: [{ spec: a, url: '/a', viewports: [375, 768, 1440], flowViewport: null }] }), { checks: [check], log: silentLogger, browser });
      expect(seen().map((s) => [s.viewport, s.perf?.widest])).toEqual([[375, false], [768, false], [1440, true]]);
      expect(seen().map((s) => s.perf?.thresholds)).toEqual([DEFAULT_PERF, DEFAULT_PERF, DEFAULT_PERF]);
      expect(seen().map((s) => s.urls.includes(`${server.url}/a`))).toEqual([true, true, true]);
    });

    it('run mode: the plan thresholds reach the check', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const { check, seen } = perfSpy();
      const thresholds = { ...DEFAULT_PERF, largeJsKb: 123, slowApiMs: 456 };
      const plan = basePlan({ perf: { thresholds }, targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] });
      await executeRun(plan, { checks: [check], log: silentLogger, browser });
      expect(seen().map((s) => s.perf)).toEqual([{ thresholds, widest: true, deadline: plan.deadline, stopped: expect.any(Function) }]);
    });

    it('run mode: plan.perf.longRequests reaches the check context of every viewport, and a plan without it gives none (control)', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const target = { spec: a, url: '/a', viewports: [375, 1440], flowViewport: null };
      const longRequests = ['/api/poll/**', '/events'];
      const withList = perfSpy();
      await executeRun(basePlan({ perf: { thresholds: DEFAULT_PERF, longRequests }, targets: [target] }), { checks: [withList.check], log: silentLogger, browser });
      expect(withList.seen().map((s) => s.perf?.longRequests)).toEqual([longRequests, longRequests]);

      const without = perfSpy();
      await executeRun(basePlan({ perf: { thresholds: DEFAULT_PERF }, targets: [target] }), { checks: [without.check], log: silentLogger, browser });
      expect(without.seen().map((s) => s.perf?.longRequests)).toEqual([undefined, undefined]);
    });

    it('crawl mode: plan.perf.longRequests reaches the check context', async () => {
      await fresh();
      const { check, seen } = perfSpy();
      await executeRun(
        basePlan({
          mode: 'crawl',
          perf: { thresholds: DEFAULT_PERF, longRequests: ['/events'] },
          crawl: { startURL: `${server.url}/b`, maxPages: 1, excludes: [], viewports: [1440] },
        }),
        { checks: [check], log: silentLogger, browser },
      );
      expect(seen().map((s) => s.perf?.longRequests)).toEqual([['/events']]);
    });

    it('crawl mode: widest only at the widest crawl viewport', async () => {
      await fresh();
      const { check, seen } = perfSpy();
      await executeRun(
        basePlan({ mode: 'crawl', crawl: { startURL: `${server.url}/b`, maxPages: 1, excludes: [], viewports: [375, 1440] } }),
        { checks: [check], log: silentLogger, browser },
      );
      expect(seen().map((s) => [s.viewport, s.perf?.widest])).toEqual([[375, false], [1440, true]]);
    });

    describe('budgets', () => {
      /** A `perf` check that records the context it gets, by page path, and raises one finding per entry of `raise`. */
      const budgetSpy = (raise: Array<{ checkId?: 'perf' | 'overflow'; target: string; suppressedBy?: { pattern: string } }> = []) => {
        const seen = new Map<string, PerfContext | undefined>();
        const check: CheckPlugin = {
          id: 'perf',
          listener: false,
          create: (ctx) => ({
            async setup() {},
            async collect() {
              seen.set(new URL(ctx.url).pathname, ctx.perf);
            },
            async evaluate(): Promise<RawFinding[]> {
              return raise.map((r) => ({
                checkId: r.checkId ?? 'perf',
                severity: 'medium' as const,
                gating: false,
                message: 'stub',
                target: r.target,
                details: { ruleId: 'budget-requests' },
                ...(r.suppressedBy ? { suppressedBy: r.suppressedBy } : {}),
              }));
            },
          }),
        };
        return { check, seen };
      };
      const BUDGETS = 'budgets:\n  lcpMs: 2500\n  requests: 5';

      it('a budget finding points at the budgets line of the spec, and any other finding at the route line (controls)', async () => {
        await fresh();
        const a = mkSpec('a', `route: /a\npurpose: p\n${BUDGETS}\nstatus: approved`);
        const { check } = budgetSpy([
          { target: 'budget:requests' },
          { target: 'budget:lcpMs' },
          { target: 'budget:cls' }, // the spec sets no cls budget, so there is no line for it
          { target: 'large-js /a.js' },
          { checkId: 'overflow', target: 'budget:requests' }, // another check never maps onto the budgets
        ]);
        const outcome = await executeRun(basePlan({ targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }), { checks: [check], log: silentLogger, browser });
        expect(a.lines['budgets.requests']).toBe(6);
        expect(a.lines['budgets.lcpMs']).toBe(5);
        expect(outcome.findings.map((f) => [f.checkId, f.target, f.evidence.specLine])).toEqual([
          ['perf', 'budget:requests', a.lines['budgets.requests']],
          ['perf', 'budget:lcpMs', a.lines['budgets.lcpMs']],
          ['perf', 'budget:cls', a.lines.route],
          ['perf', 'large-js /a.js', a.lines.route],
          ['overflow', 'budget:requests', a.lines.route],
        ]);
      });

      it('a budget finding that checks.perf.ignore suppresses points at the suppression line, not the budget line', async () => {
        await fresh();
        const a = mkSpec('a', 'route: /a\npurpose: p\nbudgets:\n  requests: 5\nchecks:\n  perf:\n    ignore:\n      - { pattern: budget-requests, reason: r }\nstatus: approved');
        const { check } = budgetSpy([{ target: 'budget:requests', suppressedBy: { pattern: 'budget-requests' } }]);
        const outcome = await executeRun(basePlan({ targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }), { checks: [check], log: silentLogger, browser });
        expect(a.lines['checks.perf.ignore.0']).toBe(9);
        expect(a.lines['budgets.requests']).toBe(5);
        expect(outcome.findings.map((f) => [f.target, f.evidence.specLine])).toEqual([['budget:requests', 9]]);
      });

      it('executeRun hands a spec\'s budgets and plan.perf.gateBudgets to the check context, and a spec without budgets gets none', async () => {
        await fresh();
        const a = mkSpec('a', `route: /a\npurpose: p\n${BUDGETS}\nstatus: approved`);
        const b = mkSpec('b', 'route: /b\npurpose: p\nstatus: approved');
        const { check, seen } = budgetSpy();
        const plan = basePlan({
          perf: { thresholds: DEFAULT_PERF, gateBudgets: true },
          targets: [
            { spec: a, url: '/a', viewports: [1440], flowViewport: null },
            { spec: b, url: '/b', viewports: [1440], flowViewport: null },
          ],
        });
        await executeRun(plan, { checks: [check], log: silentLogger, browser });
        expect(seen.get('/a')).toEqual({ thresholds: DEFAULT_PERF, widest: true, budgets: { lcpMs: 2500, requests: 5 }, gateBudgets: true, deadline: plan.deadline, stopped: expect.any(Function) });
        expect(seen.get('/b')?.budgets).toBeUndefined();
        expect(seen.get('/b')?.gateBudgets).toBe(true);
      });

      it('gateBudgets is false when the plan does not say so, and a plan with no perf at all gives the default thresholds', async () => {
        await fresh();
        const a = mkSpec('a', `route: /a\npurpose: p\n${BUDGETS}\nstatus: approved`);
        const { check, seen } = budgetSpy();
        await executeRun(basePlan({ targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }), { checks: [check], log: silentLogger, browser });
        expect(seen.get('/a')?.gateBudgets).toBeUndefined();
        expect(seen.get('/a')?.budgets).toEqual({ lcpMs: 2500, requests: 5 });
        expect(seen.get('/a')?.thresholds).toEqual(DEFAULT_PERF);
      });

      it('crawl mode: a crawled page that a spec covers gets its budgets, and a page with no spec gets none', async () => {
        await fresh();
        const a = mkSpec('a', `route: /a\npurpose: p\n${BUDGETS}\nstatus: approved`);
        const { check, seen } = budgetSpy();
        await executeRun(
          basePlan({
            mode: 'crawl',
            specs: [a],
            perf: { thresholds: DEFAULT_PERF, gateBudgets: true },
            crawl: { startURL: `${server.url}/a`, maxPages: 2, excludes: [], viewports: [1440] },
          }),
          { checks: [check], log: silentLogger, browser },
        );
        // the start page and the one page it links to that the crawl reaches within maxPages
        expect([...seen.keys()].sort()).toEqual(['/', '/a']);
        expect(seen.get('/a')?.budgets).toEqual({ lcpMs: 2500, requests: 5 });
        expect(seen.get('/a')?.gateBudgets).toBe(true);
        expect(seen.get('/')?.budgets).toBeUndefined();
        expect(seen.get('/')?.gateBudgets).toBe(true);
      });
    });
  });

  it('crawl: an unreachable start URL is an InfraError', async () => {
    await fresh();
    const dead = await startServer();
    const url = `${dead.url}/`;
    await dead.close();
    await expect(
      executeRun(basePlan({ mode: 'crawl', crawl: { startURL: url, maxPages: 5, excludes: [], viewports: [1440] } }), {
        checks: [],
        log: silentLogger,
        browser,
      }),
    ).rejects.toBeInstanceOf(InfraError);
    await expect(
      executeRun(basePlan({ mode: 'crawl', crawl: { startURL: `${server.url}/missing`, maxPages: 5, excludes: [], viewports: [1440] } }), {
        checks: [],
        log: silentLogger,
        browser,
      }),
    ).rejects.toThrow(/status 404/);
  });

  // The pool size is the behaviour, so it is measured as how many pages the server is waiting on at once, with each
  // page held by a latch and released one at a time. No clock is read.
  it.each([
    // concurrency, held pages waiting at the start, and after each of the four releases
    [1, 1, [1, 1, 1, 0]],
    [2, 2, [2, 2, 1, 0]],
  ])('concurrency %i keeps %i of four held pages in flight, and takes the next one only when a page is released', async (concurrency, atStart, afterEachRelease) => {
    await fresh();
    const paths = ['/slow1', '/slow2', '/slow3', '/slow4'];
    const site = await startLatchedServer(paths);
    let running: Promise<unknown> = Promise.resolve();
    try {
      const specs = paths.map((path, i) => mkSpec(`s${i + 1}`, `route: ${path}\npurpose: p\nstatus: approved`));
      const run = executeRun(
        basePlan({ baseURL: site.url, concurrency, targets: specs.map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null })) }),
        { checks: [], log: silentLogger, browser },
      );
      running = run;
      await vi.waitFor(() => expect(site.inFlight()).toBe(atStart), { timeout: 15_000 });
      for (const expected of afterEachRelease) {
        await site.release(site.oldest() as string);
        await vi.waitFor(() => expect(site.inFlight()).toBe(expected), { timeout: 15_000 });
      }
      const outcome = await run;
      expect(outcome.pages.map((p) => p.route).sort()).toEqual(paths);
      expect(site.peak()).toBe(concurrency);
    } finally {
      // a failed assertion must not leave the run waiting on a held page or rejecting after the test is over
      site.releaseAll();
      await running.catch(() => undefined);
      await site.close();
    }
  });
});
