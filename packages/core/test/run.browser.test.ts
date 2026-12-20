import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, request as pwRequest, type Browser, type BrowserContext } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parseSpec, resolveConfig, ConfigError, DEFAULT_PERF, type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { startWsCutter } from '../../../test/helpers/ws-cutter';
import {
  buildReport,
  createAuthStates,
  executeRun,
  exitCodeFor,
  InfraError,
  RunInterruptedError,
  silentLogger,
  type CheckPlugin,
  type FlowExecutor,
  type FlowResult,
  type Logger,
  type PerfContext,
  type RawFinding,
  type ReportMeta,
  type RunEvent,
  type RunOutcome,
  type RunPlan,
} from '../src/index';
import { STALL_WARNING_PREFIX } from '../src/pass-warnings';
import { makeTempDir } from '../../../test/helpers/tmp';

const page = (title: string, body = '') =>
  respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`);

function findingCheck(opts: { forPath: string; suppressedBy?: { pattern: string } }): CheckPlugin {
  return {
    id: 'overflow',
    listener: false,
    create: (ctx) => ({
      async setup() {},
      async collect() {},
      async evaluate(): Promise<RawFinding[]> {
        if (new URL(ctx.url).pathname !== opts.forPath) return [];
        return [
          {
            checkId: 'overflow',
            severity: 'high',
            gating: opts.suppressedBy === undefined,
            message: 'stub',
            target: 'clip:h1',
            selector: 'h1',
            ...(opts.suppressedBy ? { suppressedBy: opts.suppressedBy } : {}),
          },
        ];
      },
    }),
  };
}

/**
 * Stands in for TLS in front of a plain loopback server, so a test can watch an http start URL upgrade to https
 * without a certificate. For the one `port`: link probes fetch the http server but report the https URL they landed
 * on, and browser requests for https://localhost:<port> are served from the http server (a redirect becomes a script
 * navigation to the same Location).
 * Pass the returned `browser` to executeRun and call `restore` when done.
 */
function tlsFront(browser: Browser, port: number, hosts: string[] = ['localhost']): { browser: Browser; restore: () => void } {
  // every host in `hosts` (`localhost`, `www.localhost`) is served over "https" from the one http server
  const toHttp = (url: string): string => hosts.reduce((u, h) => u.replace(`https://${h}:${port}`, `http://${h}:${port}`), url);
  const toHttps = (url: string): string => hosts.reduce((u, h) => u.replace(`http://${h}:${port}`, `https://${h}:${port}`), url);
  const httpsHosts = new RegExp(`^https://(${hosts.map((h) => h.replace(/\./g, '\\.')).join('|')}):${port}/`);
  const bound = <T extends object>(target: T, key: string | symbol): unknown => {
    const value: unknown = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  };
  const realNewContext = pwRequest.newContext.bind(pwRequest);
  const spy = vi.spyOn(pwRequest, 'newContext').mockImplementation(async (options) => {
    const api = await realNewContext(options);
    return new Proxy(api, {
      get: (target, key) => {
        if (key !== 'fetch') return bound(target, key);
        return async (url: string, fetchOptions: Parameters<typeof target.fetch>[1]) => {
          const res = await target.fetch(toHttp(url), fetchOptions);
          return new Proxy(res, {
            get: (resTarget, resKey) => (resKey === 'url' ? () => toHttps(resTarget.url()) : bound(resTarget, resKey)),
          });
        };
      },
    });
  });
  const serveFromHttp = async (context: BrowserContext): Promise<void> => {
    await context.route(httpsHosts, async (route) => {
      const res = await fetch(route.request().url().replace(/^https:\/\/[^/]+/, `http://127.0.0.1:${port}`), { redirect: 'manual' });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        // Playwright does not route the request that follows a fulfilled redirect, so the browser is sent on by script
        await route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><script>location.replace(${JSON.stringify(location)})</script>` });
        return;
      }
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
  };
  const wrapped = new Proxy(browser, {
    get: (target, key) => {
      if (key !== 'newContext') return bound(target, key);
      return async (options: Parameters<Browser['newContext']>[0]) => {
        const context = await target.newContext(options);
        await serveFromHttp(context);
        return context;
      };
    },
  });
  return { browser: wrapped, restore: () => spy.mockRestore() };
}

/**
 * A loopback server whose `held` pages answer only when the test releases them (a latch, not a timer), and that
 * counts how many of them are waiting at once. A `plain` page answers at once.
 */
async function startLatchedServer(held: string[], plain: string[] = []) {
  const gates = new Map<string, { opened: Promise<void>; open: () => void; left: Promise<void>; leave: () => void }>();
  for (const path of held) {
    let open: () => void = () => {};
    let leave: () => void = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    const left = new Promise<void>((resolve) => (leave = resolve));
    gates.set(path, { opened, open, left, leave });
  }
  const waiting: string[] = []; // held pages that were asked for and not released yet, in arrival order
  let peak = 0;
  const routes: Record<string, RouteHandler> = {};
  for (const path of held) {
    routes[path] = async (req, res) => {
      waiting.push(path);
      peak = Math.max(peak, waiting.length);
      await gates.get(path)?.opened;
      waiting.splice(waiting.indexOf(path), 1);
      gates.get(path)?.leave();
      return page(path)(req, res);
    };
  }
  for (const path of plain) routes[path] = page(path);
  const server = await startServer({ routes });
  return {
    ...server,
    /** How many held pages are being waited on right now. */
    inFlight: (): number => waiting.length,
    /** The most held pages that were ever waited on at once. */
    peak: (): number => peak,
    /** The held page that has waited longest. */
    oldest: (): string | undefined => waiting[0],
    /** Lets the page go without waiting for the server to answer it. */
    open: (path: string): void => gates.get(path)?.open(),
    /** Lets the page go and resolves once it is no longer counted in `inFlight`. */
    release: async (path: string): Promise<void> => {
      gates.get(path)?.open();
      await gates.get(path)?.left;
    },
    releaseAll: (): void => gates.forEach((gate) => gate.open()),
  };
}

describe('executeRun', () => {
  let browser: Browser;
  let server: TestServer;
  let other: TestServer;
  let root: string;

  const mkSpec = (name: string, frontmatter: string): Spec =>
    parseSpec(`---\n${frontmatter}\n---\n`, join(root, 'specs', `${name}.md`), root).spec;

  const basePlan = (over: Partial<RunPlan> = {}): RunPlan => ({
    mode: 'run',
    baseURL: server.url,
    targets: [],
    specs: [],
    excludes: [],
    concurrency: 2,
    devServer: false,
    runDir: root,
    deadline: Date.now() + 120_000,
    ...over,
  });

  beforeAll(async () => {
    browser = await connectBrowser();
    other = await startServer({ routes: { '/x': page('Elsewhere') } });
    server = await startServer({
      routes: {
        '/': page('Home', '<a href="/a">a</a> <a href="/b/">b slash</a> <a href="/missing">missing</a> <a href="/logout">logout</a> <a href="/redir-same">same</a> <a href="/redir-cross">cross</a> <a href="/file.pdf">pdf</a> <a href="/a?x=1">aq</a>'),
        '/a': page('A', '<a href="/c">c</a> <a href="/">home</a>'),
        '/dyn': page('Dyn', '<a href="/p/1">one</a> <a href="/p/2">two</a>'),
        '/p/1': page('P1'),
        '/p/2': page('P2'),
        '/b': page('B'),
        '/c': page('C'),
        '/logout': respond.status(404),
        '/redir-same': respond.redirect('/b'),
        '/redir-cross': (req, res) => respond.redirect(`${other.url}/x`)(req, res),
        '/file.pdf': respond.text(200, '%PDF', 'application/pdf'),
        '/whoami': page('who'),
        '/login': respond.cookie('session', 'from-setup', page('Login')),
        // /members wants the cookie only a working sign-in sets; the two setup routes decide whether it does
        '/members': (req, res) =>
          (req.headers.cookie ?? '').includes('members-session=fresh') ? page('Members')(req, res) : respond.redirect('/login')(req, res),
        '/setup-fresh': respond.cookie('members-session', 'fresh', page('Signed in')),
        '/setup-stale': page('Still signed out'),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
    await other.close();
  });
  const fresh = async () => {
    root = await makeTempDir('sj-run-');
    await mkdir(join(root, 'specs'), { recursive: true });
  };

  it('run mode: two specs × two viewports give four page results with evidence, and traces only where a finding is', async () => {
    await fresh();
    const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
    const b = mkSpec('b', 'route: /b\npurpose: p\nstatus: approved');
    const outcome = await executeRun(
      basePlan({
        targets: [
          { spec: a, url: '/a', viewports: [375, 1440], flowViewport: null },
          { spec: b, url: `${server.url}/b`, viewports: [375, 1440], flowViewport: null },
        ],
      }),
      { checks: [findingCheck({ forPath: '/a' })], log: silentLogger, browser },
    );
    expect(outcome.pages).toHaveLength(4);
    expect(outcome.pages.map((p) => `${p.route}@${p.viewport}`).sort()).toEqual(['/a@1440', '/a@375', '/b@1440', '/b@375']);
    for (const p of outcome.pages) {
      expect(existsSync(join(root, p.screenshot!)), p.screenshot).toBe(true);
      expect(existsSync(join(root, p.requestLog!))).toBe(true);
      expect(Boolean(p.trace), `${p.route} trace`).toBe(p.route === '/a');
      if (p.trace) expect(existsSync(join(root, p.trace))).toBe(true);
      expect(p.specId).toBe(p.route === '/a' ? 'a' : 'b');
    }
    expect(outcome.findings).toHaveLength(2);
    for (const f of outcome.findings) {
      expect(f).toMatchObject({ route: '/a', specId: 'a', evidence: { specFile: 'specs/a.md', specLine: a.lines.route } });
    }
    expect(outcome.budgetExhausted).toBe(false);
  });

  it('run mode: a spec url is relative to the path of baseURL', async () => {
    await fresh();
    const prefixed = mkSpec('co', 'route: /checkout\npurpose: p\nstatus: approved');
    const sub = await startServer({ routes: { '/app/checkout': page('Checkout'), '/checkout': respond.status(404) } });
    try {
      const outcome = await executeRun(
        basePlan({ baseURL: `${sub.url}/app`, targets: [{ spec: prefixed, url: '/checkout', viewports: [1440], flowViewport: null }] }),
        { checks: [], log: silentLogger, browser },
      );
      expect(outcome.pages.map((p) => [new URL(p.url).pathname, p.status])).toEqual([['/app/checkout', 200]]);
      const root = await executeRun(
        basePlan({ baseURL: sub.url, targets: [{ spec: prefixed, url: '/app/checkout', viewports: [1440], flowViewport: null }] }),
        { checks: [], log: silentLogger, browser },
      );
      expect(root.pages.map((p) => [new URL(p.url).pathname, p.status])).toEqual([['/app/checkout', 200]]);
    } finally {
      await sub.close();
    }
  });

  it('run mode: a suppressed finding points at the matching suppression line', async () => {
    await fresh();
    const a = mkSpec('a', 'route: /a\npurpose: p\nchecks:\n  overflow:\n    ignore:\n      - h2\n      - { pattern: h1, reason: r }\nstatus: approved');
    const outcome = await executeRun(
      basePlan({ targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }),
      { checks: [findingCheck({ forPath: '/a', suppressedBy: { pattern: 'h1' } })], log: silentLogger, browser },
    );
    expect(outcome.findings[0]!.evidence.specLine).toBe(a.lines['checks.overflow.ignore.1']);
    expect(a.lines['checks.overflow.ignore.1']).not.toBe(a.lines.route);
  });

  it('skips passes after the deadline without navigating', async () => {
    await fresh();
    const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
    server.requests.length = 0;
    const outcome = await executeRun(
      basePlan({ deadline: Date.now() - 1, targets: [{ spec: a, url: '/a', viewports: [375, 1440], flowViewport: null }] }),
      { checks: [], log: silentLogger, browser },
    );
    expect(outcome.pages.map((p) => p.skipped)).toEqual(['time', 'time']);
    expect(outcome.budgetExhausted).toBe(true);
    expect(server.requests).toEqual([]);
  });

  // D341: a typed event per pass beside the progress lines; the lines themselves do not change
  describe('run events', () => {
    type PassEnd = Extract<RunEvent, { type: 'pass-end' }>;
    type PassStart = Extract<RunEvent, { type: 'pass-start' }>;
    const starts = (events: RunEvent[]): PassStart[] => events.filter((e): e is PassStart => e.type === 'pass-start');
    const ends = (events: RunEvent[]): PassEnd[] => events.filter((e): e is PassEnd => e.type === 'pass-end');
    const twoPages = (): RunPlan => {
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const b = mkSpec('b', 'route: /b\npurpose: p\nstatus: approved');
      return basePlan({
        concurrency: 1,
        targets: [
          { spec: a, url: '/a', viewports: [375], flowViewport: null },
          { spec: b, url: '/b', viewports: [375], flowViewport: null },
        ],
      });
    };
    const logInto = (lines: string[]): Logger => ({ ...silentLogger, info: (m) => void lines.push(m) });

    it('emits a start and an end for every pass, and the progress lines are unchanged', async () => {
      await fresh();
      const plan = twoPages();
      const checks = [findingCheck({ forPath: '/b' })];
      const plainLines: string[] = [];
      await executeRun(plan, { checks, log: logInto(plainLines), browser });
      const events: RunEvent[] = [];
      const lines: string[] = [];
      await executeRun(plan, { checks, log: logInto(lines), browser, onEvent: (e) => events.push(e) });
      expect(starts(events).map((e) => e.label).sort()).toEqual(['/a@375', '/b@375']);
      expect(ends(events).map((e) => [e.label, e.outcome, e.findings, e.scheduled]).sort()).toEqual([
        ['/a@375', 'ok', 0, 2],
        ['/b@375', 'findings', 1, 2],
      ]);
      expect(ends(events).map((e) => e.finished).sort()).toEqual([1, 2]);
      for (const e of ends(events)) {
        expect(e).toMatchObject({ kind: 'page', width: 375, route: e.label.split('@')[0], url: `${server.url}${e.route}` });
        expect(e.durationMs).toBeGreaterThanOrEqual(0);
      }
      expect(lines.filter((l) => l.startsWith('['))).toHaveLength(2);
      // the same lines, in the same order, as the run without a listener (timings differ)
      const untimed = (all: string[]): string[] => all.map((l) => l.replace(/ [\d.]+s$/, ''));
      expect(untimed(lines)).toEqual(untimed(plainLines));
      for (const end of ends(events)) {
        expect(events.indexOf(end)).toBeGreaterThan(events.findIndex((s) => s.type === 'pass-start' && s.label === end.label));
      }
    });

    it('a start carries the passes scheduled so far, and a crawl round is an event of its own', async () => {
      await fresh();
      const events: RunEvent[] = [];
      await executeRun(
        basePlan({ mode: 'crawl', crawl: { startURL: `${server.url}/dyn`, maxPages: 5, excludes: [], viewports: [375] } }),
        { checks: [], log: silentLogger, browser, onEvent: (e) => events.push(e) },
      );
      const rounds = events.filter((e) => e.type === 'round');
      expect(rounds[0]).toEqual({ type: 'round', round: 1, pages: 1 });
      expect(rounds[1]).toEqual({ type: 'round', round: 2, pages: 2 });
      expect(starts(events).map((e) => e.scheduled)).toEqual([1, 3, 3]);
      expect(ends(events).map((e) => e.scheduled)).toEqual([1, 3, 3]);
    });

    it('a listener that throws does not stop the run', async () => {
      await fresh();
      const plan = twoPages();
      const checks = [findingCheck({ forPath: '/b' })];
      const baseline = await executeRun(plan, { checks, log: silentLogger, browser });
      let calls = 0;
      const outcome = await executeRun(plan, {
        checks,
        log: silentLogger,
        browser,
        onEvent: () => {
          calls++;
          throw new Error('listener broke');
        },
      });
      expect(calls).toBe(4);
      const shape = (o: RunOutcome) => ({ pages: o.pages.map((p) => [p.route, p.status]), findings: o.findings.map((f) => [f.route, f.checkId]) });
      expect(shape(outcome)).toEqual(shape(baseline));
      expect(outcome.findings).toHaveLength(1);
    });

    it('a pass skipped for the time budget ends as skipped with no start, flows passes included', async () => {
      await fresh();
      const s = mkSpec('checkout', 'route: /checkout\npurpose: p\nflows:\n  - id: buy\n    steps: [Click buy]\nstatus: approved');
      const flows: FlowExecutor = { run: async () => Promise.reject(new Error('no flow runs past the deadline')) };
      server.requests.length = 0;
      const events: RunEvent[] = [];
      await executeRun(
        basePlan({ concurrency: 1, deadline: Date.now() - 1, targets: [{ spec: s, url: '/checkout', viewports: [1440], flowViewport: 1440 }] }),
        { checks: [], log: silentLogger, browser, flows, onEvent: (e) => events.push(e) },
      );
      expect(starts(events)).toEqual([]);
      expect(ends(events).map((e) => [e.label, e.kind, e.outcome, e.findings, e.durationMs, e.finished, e.scheduled])).toEqual([
        ['/checkout@1440', 'page', 'skipped', 0, 0, 1, 2],
        ['/checkout@1440:flows', 'flows', 'skipped', 0, 0, 2, 2],
      ]);
      expect(server.requests).toEqual([]);
    });

    it('a page that does not load ends as not-loaded, beside one that loads', async () => {
      await fresh();
      const gone = await startServer({ routes: { '/x': page('Gone') } });
      const deadURL = `${gone.url}/x`;
      await gone.close();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const x = mkSpec('x', 'route: /x\npurpose: p\nstatus: approved');
      const events: RunEvent[] = [];
      await executeRun(
        basePlan({
          concurrency: 1,
          targets: [
            { spec: a, url: '/a', viewports: [375], flowViewport: null },
            { spec: x, url: deadURL, viewports: [375], flowViewport: null },
          ],
        }),
        { checks: [], log: silentLogger, browser, onEvent: (e) => events.push(e) },
      );
      expect(ends(events).map((e) => [e.label, e.outcome]).sort()).toEqual([
        ['/a@375', 'ok'],
        ['/x@375', 'not-loaded'],
      ]);
    });

    it('an event URL with a token is redacted, while the page was requested with the token', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      server.requests.length = 0;
      const events: RunEvent[] = [];
      await executeRun(
        basePlan({ targets: [{ spec: a, url: '/a?token=abc123456', viewports: [375], flowViewport: null }] }),
        { checks: [], log: silentLogger, browser, onEvent: (e) => events.push(e) },
      );
      expect(server.requests.some((r) => r.url === '/a?token=abc123456')).toBe(true);
      expect([...starts(events), ...ends(events)].map((e) => e.url)).toEqual([`${server.url}/a?token=REDACTED`, `${server.url}/a?token=REDACTED`]);
      expect(JSON.stringify(events)).not.toContain('abc123456');
    });
  });

  // D163: one progress line per finished pass; `debug` carries a pass's warnings before that pass's line
  describe('progress lines', () => {
    /** Every line of the run in the order it arrived, tagged with its level. */
    const capture = () => {
      const lines: string[] = [];
      const log: Logger = {
        debug: (m) => void lines.push(`debug ${m}`),
        info: (m) => void lines.push(`info ${m}`),
        warn: () => undefined,
        error: () => undefined,
      };
      return { lines, log, info: () => lines.filter((l) => l.startsWith('info ')).map((l) => l.slice(5)) };
    };
    /** The `<label>` of every `[n/m] <label> <n> findings <s>s` line (the crawl's `round N` lines are not passes). */
    const passLabels = (info: string[]): string[] =>
      info.filter((l) => l.startsWith('[')).map((l) => l.replace(/^\[\d+\/\d+\] /, '').replace(/ \d+ findings? \d+\.\ds$/, ''));
    const FLOW_SPEC = 'route: /checkout\npurpose: p\nflows:\n  - id: buy\n    steps: [Click buy]\nstatus: approved';
    const stubFlows: FlowExecutor = {
      async run(_page, input): Promise<FlowResult> {
        return { specId: input.spec.id, route: input.spec.frontmatter.route, flowId: input.flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 };
      },
    };
    const manyFindings = (count: number, warnings: string[] = []): CheckPlugin => ({
      id: 'overflow',
      listener: false,
      create: () => ({
        async setup() {},
        async collect() {},
        async evaluate(): Promise<RawFinding[]> {
          return Array.from({ length: count }, (_, i) => ({ checkId: 'overflow', severity: 'high', gating: true, message: 'stub', target: `clip:.n${i}`, selector: 'h1' }));
        },
        warnings: () => warnings,
      }),
    });

    it('a pass skipped for the time budget reads "skipped (time budget)", numbered out of all scheduled, and navigates nowhere', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const b = mkSpec('b', 'route: /b\npurpose: p\nstatus: approved');
      server.requests.length = 0;
      const { log, info } = capture();
      await executeRun(
        basePlan({
          concurrency: 1,
          deadline: Date.now() - 1,
          targets: [
            { spec: a, url: '/a', viewports: [1440], flowViewport: null },
            { spec: b, url: '/b', viewports: [1440], flowViewport: null },
          ],
        }),
        { checks: [], log, browser },
      );
      expect(info()).toEqual(['[1/2] /a@1440 skipped (time budget)', '[2/2] /b@1440 skipped (time budget)']);
      expect(server.requests).toEqual([]);
    });

    it('a flows pass skipped for the time budget carries the :flows label', async () => {
      await fresh();
      const s = mkSpec('checkout', FLOW_SPEC);
      server.requests.length = 0;
      const { log, info } = capture();
      await executeRun(
        basePlan({ concurrency: 1, deadline: Date.now() - 1, targets: [{ spec: s, url: '/checkout', viewports: [1440], flowViewport: 1440 }] }),
        { checks: [], log, browser, flows: stubFlows },
      );
      expect(info().map((l) => l.replace(/^\[\d\/2\] /, '')).sort()).toEqual(['/checkout@1440 skipped (time budget)', '/checkout@1440:flows skipped (time budget)']);
      expect(info().map((l) => l.slice(0, 5)).sort()).toEqual(['[1/2]', '[2/2]']);
      expect(server.requests).toEqual([]);
    });

    it('a finished flows pass reads "<route>@<width>:flows <n> findings <seconds>s", beside its page pass', async () => {
      await fresh();
      const own = await startServer({ routes: { '/checkout': page('Checkout') } });
      try {
        const s = mkSpec('checkout', FLOW_SPEC);
        const { log, info } = capture();
        await executeRun(
          basePlan({ baseURL: own.url, targets: [{ spec: s, url: '/checkout', viewports: [1440], flowViewport: 1440 }] }),
          { checks: [], log, browser, flows: stubFlows },
        );
        expect(info().filter((l) => l.includes(':flows'))).toHaveLength(1);
        expect(info().find((l) => l.includes(':flows'))).toMatch(/^\[\d+\/2\] \/checkout@1440:flows 0 findings \d+\.\ds$/);
        expect(info().find((l) => !l.includes(':flows'))).toMatch(/^\[\d+\/2\] \/checkout@1440 0 findings \d+\.\ds$/);
      } finally {
        await own.close();
      }
    });

    it.each([
      [1, '1 finding'],
      [2, '2 findings'],
      [0, '0 findings'],
    ])('a pass with %i finding(s) reads "%s"', async (count, words) => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const { log, info } = capture();
      await executeRun(basePlan({ targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }), { checks: [manyFindings(count)], log, browser });
      expect(info()).toHaveLength(1);
      expect(info()[0]).toMatch(new RegExp(`^\\[1/1\\] /a@1440 ${words} \\d+\\.\\ds$`));
    });

    it('a pass warning arrives on debug as "<label>: <warning>" before that pass\'s info line', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const { lines, log } = capture();
      await executeRun(basePlan({ targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }), { checks: [manyFindings(1, ['a note'])], log, browser });
      expect(lines).toHaveLength(2);
      expect(lines[0]).toBe('debug /a@1440: a note');
      expect(lines[1]).toMatch(/^info \[1\/1\] \/a@1440 1 finding \d+\.\ds$/);
    });

    // D291: a page that stalled makes the run exit 3, so its warning is not for `--verbose` only
    it('a stall warning arrives on warn, not on debug, so a default run shows why it exits 3', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const lines: string[] = [];
      const log: Logger = {
        debug: (m) => void lines.push(`debug ${m}`),
        info: (m) => void lines.push(`info ${m}`),
        warn: (m) => void lines.push(`warn ${m}`),
        error: () => undefined,
      };
      const stall = `${STALL_WARNING_PREFIX} within 20 s (check a11y, collect); it was closed and its other reads were skipped`;
      await executeRun(basePlan({ targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }), { checks: [manyFindings(0, [stall, 'a note'])], log, browser });
      expect(lines.slice(0, 2)).toEqual([`warn /a@1440: ${stall}`, 'debug /a@1440: a note']);
    });

    // D212: two pages of one dynamic route printed the same label
    it('crawl: two URLs of one dynamic route print their own paths, and run mode keeps the route (control)', async () => {
      await fresh();
      const dyn = mkSpec('p-id', 'route: /p/[id]\npurpose: p\nurl: /p/1\nstatus: approved');
      const crawl = capture();
      await executeRun(
        basePlan({ mode: 'crawl', specs: [dyn], crawl: { startURL: `${server.url}/dyn`, maxPages: 10, excludes: [], viewports: [1440] } }),
        { checks: [], log: crawl.log, browser },
      );
      const labels = passLabels(crawl.info()).sort();
      expect(labels).toEqual(['/dyn@1440', '/p/1@1440', '/p/2@1440']);

      const run = capture();
      await executeRun(basePlan({ targets: [{ spec: dyn, url: '/p/1', viewports: [1440], flowViewport: null }] }), { checks: [], log: run.log, browser });
      expect(run.info()).toHaveLength(1);
      expect(run.info()[0]).toMatch(/^\[1\/1\] \/p\/\[id\]@1440 0 findings \d+\.\ds$/);
    });

    it('crawl: a secret in a page\'s query is redacted in the label (D178)', async () => {
      await fresh();
      const own = await startServer({ routes: { '/': page('Home', '<a href="/tok?token=s3cret-value&view=full">t</a>'), '/tok': page('Tok') } });
      try {
        const crawl = capture();
        await executeRun(
          basePlan({ baseURL: own.url, mode: 'crawl', crawl: { startURL: `${own.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
          { checks: [manyFindings(0, ['a note'])], log: crawl.log, browser },
        );
        expect(passLabels(crawl.info()).sort()).toEqual(['/@1440', '/tok?token=REDACTED&view=full@1440']);
        expect(crawl.lines.join('\n')).not.toContain('s3cret-value');
        expect(crawl.lines).toContain('debug /tok?token=REDACTED&view=full@1440: a note');
      } finally {
        await own.close();
      }
    });

    it('crawl: a page that differs from its route only by its query prints the query too', async () => {
      await fresh();
      const crawl = capture();
      await executeRun(
        basePlan({ mode: 'crawl', crawl: { startURL: `${server.url}/`, maxPages: 50, excludes: [], viewports: [1440] } }),
        { checks: [], log: crawl.log, browser },
      );
      const labels = passLabels(crawl.info());
      expect(labels).toContain('/a?x=1@1440');
      expect(labels).toContain('/a@1440');
    });
  });

  // 5.1 M-2: the CLI always passes `http` (an empty object by default), so a run with no header or credential still made
  // two probe contexts per auth state and built the origin dispatcher.
  describe('link-probe contexts (D205)', () => {
    /** The options of every `pwRequest.newContext` call of one run of /a with `http`. */
    const contextsOf = async (http: RunPlan['http']): Promise<Array<{ extraHTTPHeaders?: unknown; httpCredentials?: unknown }>> => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const realNew = pwRequest.newContext.bind(pwRequest);
      const spy = vi.spyOn(pwRequest, 'newContext').mockImplementation((options) => realNew(options));
      try {
        await executeRun(basePlan({ ...(http ? { http } : {}), targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }), {
          checks: [],
          log: silentLogger,
          browser,
        });
        return spy.mock.calls.map(([options]) => (options ?? {}) as { extraHTTPHeaders?: unknown; httpCredentials?: unknown });
      } finally {
        spy.mockRestore();
      }
    };

    it.each([
      ['an empty http', {}],
      ['only ignoreHTTPSErrors', { ignoreHTTPSErrors: true }],
      ['an empty headers object', { headers: {} }],
    ] as const)('makes one probe context per auth state when %s holds no header and no credential', async (_name, http) => {
      const created = await contextsOf(http);
      expect(created).toHaveLength(1);
      expect(created[0]?.extraHTTPHeaders).toBeUndefined();
    });

    // the last context of each is the before-load probe of the one page pass, which carries the access too (F4, D352)
    it('makes two when there is a header (the app origin gets it, any other origin goes through the plain one), and one for the page pass probe', async () => {
      const created = await contextsOf({ headers: { 'x-a': '1' } });
      expect(created.map((o) => o.extraHTTPHeaders)).toEqual([undefined, { 'x-a': '1' }, { 'x-a': '1' }]);
    });

    it('makes two when there is a credential, and one for the page pass probe', async () => {
      const created = await contextsOf({ credentials: { username: 'u', password: 'p' } });
      expect(created).toHaveLength(3);
      expect(created.map((o) => o.httpCredentials !== undefined)).toEqual([false, true, true]);
    });

    // F19: `new URL(url)` threw inside the dispatcher, so a check that asked about a URL that does not parse (an anchor
    // `href="http://[bad"` gives that raw string) got an exception where the probe answers `{ status: null, error }`.
    it('a URL that does not parse is answered as a failed probe, never an exception that makes the check incomplete', async () => {
      await fresh();
      const answers: unknown[] = [];
      const asker: CheckPlugin = {
        id: 'broken-links',
        listener: false,
        create: (ctx) => ({
          async setup() {},
          async collect() {
            answers.push(await ctx.links.check('http://[bad'));
          },
          async evaluate() {
            return [];
          },
        }),
      };
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const outcome = await executeRun(
        basePlan({ http: { headers: { 'x-a': '1' } }, targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }),
        { checks: [asker], log: silentLogger, browser },
      );
      expect(answers).toHaveLength(1);
      expect(answers[0]).toMatchObject({ status: null, method: 'GET', error: expect.any(String) });
      expect(outcome.pages.map((p) => p.incomplete)).toEqual([undefined]);
      const meta: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: server.url, devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
      expect(buildReport(outcome, meta, { baseline: null, specs: [a] }).summary.exitCode).toBe(0);
    });
  });

  describe('a run that crashes keeps what it measured', () => {
    const meta: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: 'http://localhost', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
    const target = (spec: Spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null });
    const interrupted = async (run: Promise<unknown>): Promise<RunInterruptedError> => {
      const error = await run.then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(RunInterruptedError);
      return error as RunInterruptedError;
    };

    it('a browser that disconnects mid-run throws with the pages finished before it, and the report that follows exits 2', async () => {
      await fresh();
      const cutter = await startWsCutter(inject('wsEndpoint'));
      const own = await chromium.connect(cutter.endpoint);
      const site = await startServer({
        routes: {
          '/a': page('A'),
          '/b': (_req, res) => {
            cutter.cut(); // the browser is gone before this page answers
            res.writeHead(200).end();
          },
          '/c': page('C'),
        },
      });
      try {
        const specs = ['a', 'b', 'c'].map((n) => mkSpec(n, `route: /${n}\npurpose: p\nstatus: approved`));
        const error = await interrupted(
          executeRun(basePlan({ baseURL: site.url, concurrency: 1, targets: specs.map(target) }), { checks: [], log: silentLogger, browser: own }),
        );
        expect(error.partial.pages.map((p) => [p.route, p.status])).toEqual([['/a', 200]]);
        expect(error.reason).toBeInstanceOf(Error);
        expect((error.reason as Error).message).toMatch(/closed|disconnected/i);
        const report = buildReport(error.partial, { ...meta, crash: (error.reason as Error).message }, { baseline: null, specs });
        expect(report.summary.exitCode).toBe(2);
        expect(report.pages.map((p) => p.route)).toEqual(['/a']);
        expect(report.warnings.some((w) => w.includes((error.reason as Error).message))).toBe(true);
      } finally {
        await site.close();
        await cutter.close();
      }
    });

    it('stops scheduling pages after the first error, and lets a page already running finish into the partial result', async () => {
      await fresh();
      // /slow1 is held by the server until the auth stub throws, so the order is forced by a latch, not by a timer
      const site = await startLatchedServer(['/slow1'], ['/whoami', '/a', '/b']);
      try {
        const slow = mkSpec('slow', 'route: /slow1\npurpose: p\nstatus: approved');
        const bad = mkSpec('bad', 'route: /whoami\npurpose: p\nauth: broken\nstatus: approved');
        const queuedA = mkSpec('queued-a', 'route: /a\npurpose: p\nstatus: approved');
        const queuedB = mkSpec('queued-b', 'route: /b\npurpose: p\nstatus: approved');
        // concurrency 2: the two workers take `slow` and `bad` first
        const error = await interrupted(
          executeRun(basePlan({ baseURL: site.url, concurrency: 2, targets: [slow, bad, queuedA, queuedB].map(target) }), {
            checks: [],
            log: silentLogger,
            browser,
            auth: {
              async storageStatePath(name) {
                // `slow` is loading (the server holds it) when `bad` fails; letting it go now makes it finish after the failure
                await vi.waitFor(() => expect(site.inFlight()).toBe(1), { timeout: 15_000 });
                site.open('/slow1');
                throw new InfraError(`auth "${name}" is not available`);
              },
            },
          }),
        );
        expect((error.reason as Error).message).toBe('auth "broken" is not available');
        // /slow1 was in flight when `bad` failed and finished; /a and /b were still queued and never started
        expect(error.partial.pages.map((p) => p.route)).toEqual(['/slow1']);
        expect(site.requests.map((q) => q.url)).toContain('/slow1');
        expect(site.requests.map((q) => q.url)).not.toContain('/a');
        expect(site.requests.map((q) => q.url)).not.toContain('/b');
      } finally {
        site.releaseAll();
        await site.close();
      }
    });

    // F18: when the second probe context cannot be created, the first one was left open: the cleanup awaits the rejected
    // promise and has nothing to dispose.
    it('a probe context that cannot be created closes the one made before it, and the run ends interrupted', async () => {
      await fresh();
      const a = mkSpec('a', 'route: /a\npurpose: p\nstatus: approved');
      const realNew = pwRequest.newContext.bind(pwRequest);
      const disposed = vi.fn();
      let calls = 0;
      const spy = vi.spyOn(pwRequest, 'newContext').mockImplementation(async (options) => {
        calls++;
        if (calls === 2) throw new Error('no more contexts');
        const real = await realNew(options);
        return new Proxy(real, {
          get: (target, key) => {
            if (key === 'dispose') {
              return async () => {
                disposed();
                await target.dispose();
              };
            }
            const value: unknown = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      });
      try {
        const error = await interrupted(
          executeRun(basePlan({ http: { headers: { 'x-a': '1' } }, targets: [target(a)] }), { checks: [], log: silentLogger, browser }),
        );
        expect((error.reason as Error).message).toBe('no more contexts');
        expect(calls).toBe(2); // the plain context was made, the secured one failed (positive control for the spy)
        expect(disposed).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });

    // Final review A5: `admit` runs between rounds, outside the pool, and resolves the auth state of the spec that a
    // newly found link matches; a state that cannot be loaded there used to lose every page of the earlier rounds.
    it('a crawl whose auth state first fails between rounds throws RunInterruptedError with the pages of the first round, and the report exits 2', async () => {
      await fresh();
      const site = await startServer({
        routes: { '/': page('Home', '<a href="/members">members</a> <a href="/about">about</a>'), '/members': page('Members'), '/about': page('About') },
      });
      try {
        const members = mkSpec('members', 'route: /members\npurpose: p\nauth: user\nstatus: approved');
        const error = await interrupted(
          executeRun(
            basePlan({ mode: 'crawl', baseURL: site.url, specs: [members], crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: [], viewports: [1440] } }),
            {
              checks: [],
              log: silentLogger,
              browser,
              auth: {
                async storageStatePath(name) {
                  throw new InfraError(`auth "${name}": state file is missing and it has no setup script`);
                },
              },
            },
          ),
        );
        expect((error.reason as Error).message).toBe('auth "user": state file is missing and it has no setup script');
        expect(error.partial.pages.map((p) => new URL(p.url).pathname)).toEqual(['/']);
        const report = buildReport(error.partial, { ...meta, mode: 'crawl', baseURL: site.url, crash: (error.reason as Error).message }, { baseline: null, specs: [members] });
        expect(report.summary.exitCode).toBe(2);
        expect(report.pages).toHaveLength(1);
      } finally {
        await site.close();
      }
    });
  });

  // Final review F21, FA #8: pages and findings were sorted but `warnings` kept the order the jobs finished in, and a
  // warning that does not depend on the width was written once per viewport.
  describe('pass warnings (D203)', () => {
    /** A check whose pass always warns, so each page gives one pass warning that names its own path. */
    const warningCheck: CheckPlugin = {
      id: 'overflow',
      listener: false,
      create: (ctx) => ({
        async setup() {},
        async collect() {},
        async evaluate(): Promise<RawFinding[]> {
          return [];
        },
        warnings: () => [`saw ${new URL(ctx.url).pathname}`],
      }),
    };

    /**
     * Runs `/o1`, `/o2` and `/o3` at concurrency 3. Each page's response is held by the server until the test releases it,
     * in `order`, and the next release waits for the progress line of the pass that the last one let finish: the passes
     * finish in exactly that order, with no timer deciding it.
     */
    const runFinishingIn = async (order: string[]): Promise<string[]> => {
      await fresh();
      const specs = ['/o1', '/o2', '/o3'].map((route, i) => mkSpec(`o${i + 1}`, `route: ${route}\npurpose: p\nstatus: approved`));
      const release = new Map<string, () => void>();
      const held = new Map<string, Promise<void>>(order.map((path) => [path, new Promise<void>((resolve) => release.set(path, resolve))]));
      const finished = new Map<string, () => void>();
      const done = new Map<string, Promise<void>>(order.map((path) => [path, new Promise<void>((resolve) => finished.set(path, resolve))]));
      const site = await startServer({
        routes: Object.fromEntries(
          order.map((path): [string, RouteHandler] => [
            path,
            async (req, res) => {
              await held.get(path);
              return page(path)(req, res);
            },
          ]),
        ),
      });
      const log = {
        ...silentLogger,
        info: (message: string) => {
          for (const [path, resolve] of finished) if (message.includes(` ${path}@1440 `)) resolve();
        },
      };
      let running: Promise<unknown> = Promise.resolve();
      try {
        const run = executeRun(
          basePlan({ baseURL: site.url, concurrency: 3, targets: specs.map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null })) }),
          { checks: [warningCheck], log, browser },
        );
        running = run;
        // all three pages are asked for before the first one is let go
        await vi.waitFor(() => expect(site.requests.filter((q) => order.includes(q.url))).toHaveLength(3), { timeout: 15_000 });
        for (const path of order) {
          release.get(path)?.();
          await done.get(path);
        }
        return (await run).warnings;
      } finally {
        for (const resolve of release.values()) resolve();
        await running.catch(() => undefined);
        await site.close();
      }
    };

    it('gives the same warnings whichever pass finishes first', async () => {
      const forward = await runFinishingIn(['/o1', '/o2', '/o3']);
      const reverse = await runFinishingIn(['/o3', '/o2', '/o1']);
      expect(forward).toEqual(['/o1@1440: saw /o1', '/o2@1440: saw /o2', '/o3@1440: saw /o3']);
      expect(reverse).toEqual(forward);
    });

    it('writes a warning that does not depend on the width once, naming every viewport that gave it', async () => {
      await fresh();
      const site = await startServer({ routes: { '/go': respond.redirect('/home'), '/home': page('Home') } });
      try {
        const spec = mkSpec('go', 'route: /go\npurpose: p\nstatus: approved');
        const outcome = await executeRun(
          basePlan({ baseURL: site.url, targets: [{ spec, url: '/go', viewports: [375, 768, 1440], flowViewport: null }] }),
          { checks: [], log: silentLogger, browser },
        );
        expect(outcome.warnings).toEqual(['/go@375,768,1440: landed on /home instead of /go; checked where it landed']);
      } finally {
        await site.close();
      }
    });

    it('keeps the run-level warnings, in the order they came, before the pass warnings', async () => {
      await fresh();
      const site = await startServer({
        routes: { '/': page('Home', '<a href="/bye">bye</a> <a href="/a">a</a> <a href="/b">b</a>'), '/bye': respond.redirect('/logout'), '/logout': page('Out'), '/a': page('A'), '/b': page('B') },
      });
      try {
        const outcome = await executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, concurrency: 3, crawl: { startURL: `${site.url}/`, maxPages: 2, excludes: [], viewports: [1440] } }),
          { checks: [warningCheck], log: silentLogger, browser },
        );
        expect(outcome.warnings).toEqual([
          `link ${site.url}/bye redirects to the excluded path /logout; not visited`,
          'page limit reached: checked 2 pages and found at least 1 more; raise it with --max-pages <n> (up to 1000)',
          '/@1440: saw /',
          '/a@1440: saw /a',
        ]);
        expect(outcome.excludedPaths).toEqual(['/logout']); // the landing path of /bye, which an exclude glob kept the crawl from visiting
        expect(outcome.skippedPaths).toBeUndefined(); // an anonymous crawl has no safety list
      } finally {
        await site.close();
      }
    });

    // D304: an excluded pathname can hold a token (an unsubscribe or reset link): it is masked where it is recorded, and
    // each place that records one is held by its own test, because a dropped mask at one of them leaves the rest green
    describe('a token in an excluded path is masked wherever the run names the path', () => {
      // a UUID as written, hyphens in: its longest run of letters and digits is 12
      const token = () => randomUUID();
      /** The crawl of `/` of `site`; `plan` and `crawl` are the exclude globs the page pass and the admission each see. */
      const crawlOf = async (site: TestServer, passExcludes: string[], crawlExcludes: string[]) => {
        await fresh();
        return executeRun(
          basePlan({ mode: 'crawl', baseURL: site.url, excludes: passExcludes, crawl: { startURL: `${site.url}/`, maxPages: 10, excludes: crawlExcludes, viewports: [1440] } }),
          { checks: [], log: silentLogger, browser },
        );
      };

      it('a link the page pass drops for an exclude glob is named as /members/REDACTED', async () => {
        const t = token();
        expect(t).toHaveLength(36);
        const site = await startServer({ routes: { '/': page('Home', `<a href="/members/${t}">m</a> <a href="/about">about</a>`), '/about': page('About') } });
        try {
          const outcome = await crawlOf(site, ['/members/**'], ['/members/**']);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']); // positive control: the crawl ran
          expect(site.requests.map((q) => q.url)).not.toContain(`/members/${t}`);
          expect(outcome.excludedPaths).toEqual(['/members/REDACTED']);
          expect(JSON.stringify(outcome)).not.toContain(t);
        } finally {
          await site.close();
        }
      });

      it('a link that only the crawl exclude list matches (admission) is named as /members/REDACTED', async () => {
        const t = token();
        const site = await startServer({ routes: { '/': page('Home', `<a href="/members/${t}">m</a> <a href="/about">about</a>`), '/about': page('About') } });
        try {
          const outcome = await crawlOf(site, [], ['/members/**']);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']);
          expect(site.requests.map((q) => q.url)).not.toContain(`/members/${t}`);
          expect(outcome.excludedPaths).toEqual(['/members/REDACTED']);
          expect(JSON.stringify(outcome)).not.toContain(t);
        } finally {
          await site.close();
        }
      });

      it('a link redirected to an excluded path is named with both paths masked, in the warning and in excludedPaths', async () => {
        const [from, to] = [token(), token()];
        const site = await startServer({
          routes: {
            '/': page('Home', `<a href="/${from}">go</a> <a href="/about">about</a>`),
            [`/${from}`]: respond.redirect(`/members/${to}`),
            [`/members/${to}`]: page('Members'),
            '/about': page('About'),
          },
        });
        try {
          const outcome = await crawlOf(site, [], ['/members/**']);
          expect(outcome.pages.map((p) => new URL(p.url).pathname).sort()).toEqual(['/', '/about']);
          expect(outcome.warnings).toEqual([`link ${site.url}/REDACTED redirects to the excluded path /members/REDACTED; not visited`]);
          expect(outcome.excludedPaths).toEqual(['/members/REDACTED']);
          const text = JSON.stringify(outcome);
          expect(text).not.toContain(from);
          expect(text).not.toContain(to);
        } finally {
          await site.close();
        }
      });

      it('a start URL that is itself excluded, or that lands on an excluded path, is an InfraError with the path masked', async () => {
        const [start, landed] = [token(), token()];
        const site = await startServer({
          routes: { [`/members/${start}`]: page('Start'), '/bye': respond.redirect(`/members/${landed}`), [`/members/${landed}`]: page('Members') },
        });
        try {
          await fresh();
          const run = (path: string) =>
            executeRun(
              basePlan({ mode: 'crawl', baseURL: site.url, crawl: { startURL: `${site.url}${path}`, maxPages: 5, excludes: ['/members/**'], viewports: [1440] } }),
              { checks: [], log: silentLogger, browser },
            ).catch((e: unknown) => e);
          const excluded = await run(`/members/${start}`);
          expect(excluded).toBeInstanceOf(InfraError);
          expect((excluded as Error).message).toBe(
            `cannot crawl ${site.url}/members/${start}: the start path /members/REDACTED is excluded (a built-in exclude or crawl.exclude), so no page would be visited`,
          );
          const redirected = await run('/bye');
          expect(redirected).toBeInstanceOf(InfraError);
          expect((redirected as Error).message).toBe(
            `cannot crawl ${site.url}/bye: it lands on /members/REDACTED, which is excluded (a built-in exclude or crawl.exclude), so no page would be visited`,
          );
          expect((redirected as Error).message).not.toContain(landed);
        } finally {
          await site.close();
        }
      });
    });
  });

  describe('a check that did not complete is never a pass (D140)', () => {
    const meta: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: 'http://localhost', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
    /** A check that either throws in `where` or finishes cleanly, and records which hooks ran. */
    const check = (id: CheckPlugin['id'], throwIn: 'collect' | 'evaluate' | null, ran: string[]): CheckPlugin => ({
      id,
      listener: false,
      create: () => ({
        async setup() {},
        async collect() {
          ran.push(`${id}:collect`);
          if (throwIn === 'collect') throw new Error(`${id} blew up`);
        },
        async evaluate() {
          ran.push(`${id}:evaluate`);
          if (throwIn === 'evaluate') throw new Error(`${id} blew up`);
          return [];
        },
      }),
    });
    const runSpec = async (checks: CheckPlugin[], status: 'approved' | 'draft') => {
      await fresh();
      const a = mkSpec('a', `route: /a\npurpose: p\nstatus: ${status}`);
      const outcome = await executeRun(
        basePlan({ targets: [{ spec: a, url: '/a', viewports: [375, 1440], flowViewport: null }] }),
        { checks, log: silentLogger, browser },
      );
      return { outcome, report: buildReport(outcome, meta, { baseline: null, specs: [a] }) };
    };

    it.each(['collect', 'evaluate'] as const)('a throwing collector marks the check incomplete and exits 3 (throws in %s)', async (where) => {
      const ran: string[] = [];
      const { outcome, report } = await runSpec([check('overflow', where, ran), check('console', null, ran)], 'approved');
      // the passing check ran beside the throwing one, and only the throwing one is incomplete
      expect(ran).toContain('console:evaluate');
      expect(outcome.pages.map((p) => [p.viewport, p.incomplete])).toEqual([[375, ['overflow']], [1440, ['overflow']]]);
      expect(outcome.warnings.join('\n')).toContain(`overflow failed during ${where}`);
      expect(report.summary).toMatchObject({ gating: 0, exitCode: 3 });
      expect(exitCodeFor(report)).toBe(3);
    });

    it('a clean page with all checks complete still exits 0', async () => {
      const { outcome, report } = await runSpec([check('overflow', null, []), check('console', null, [])], 'approved');
      expect(outcome.pages).toHaveLength(2);
      expect(outcome.pages.every((p) => p.incomplete === undefined)).toBe(true);
      expect(report.summary.exitCode).toBe(0);
    });

    it('an incomplete check on a draft spec page does not change the exit code', async () => {
      const { outcome, report } = await runSpec([check('overflow', 'collect', [])], 'draft');
      expect(outcome.pages.map((p) => p.incomplete)).toEqual([['overflow'], ['overflow']]);
      expect(report.pages.map((p) => p.incomplete)).toEqual([undefined, undefined]);
      expect(outcome.warnings.join('\n')).toContain('overflow failed during collect');
      expect(report.summary.exitCode).toBe(0);
    });
  });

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
      await executeRun(basePlan({ perf: { thresholds }, targets: [{ spec: a, url: '/a', viewports: [1440], flowViewport: null }] }), { checks: [check], log: silentLogger, browser });
      expect(seen().map((s) => s.perf)).toEqual([{ thresholds, widest: true }]);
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
        await executeRun(
          basePlan({
            perf: { thresholds: DEFAULT_PERF, gateBudgets: true },
            targets: [
              { spec: a, url: '/a', viewports: [1440], flowViewport: null },
              { spec: b, url: '/b', viewports: [1440], flowViewport: null },
            ],
          }),
          { checks: [check], log: silentLogger, browser },
        );
        expect(seen.get('/a')).toEqual({ thresholds: DEFAULT_PERF, widest: true, budgets: { lcpMs: 2500, requests: 5 }, gateBudgets: true });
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
        const asker: CheckPlugin = {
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
        };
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
          expect(contexts).toEqual([true, true]); // one browser context per page, each with the opt-out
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

    // A saved sign-in is never sent to an origin the user did not type (spec 8.1). A downgrade from https to http would put
    // every cookie without `Secure` in clear text on the wire, so the crawl stops at the hop instead of probing it (D323).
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

  describe('signed-in safety: a pass with a saved sign-in never requests a destructive path', () => {
    const DESTRUCTIVE = ['/Account/LogOff', '/account/delete', '/logout', '/users/sign_out'];
    const SIGNED_IN = `${JSON.stringify({ cookies: [{ name: 'sj_session', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`;
    /** A check that probes `/bye` through the link cache of the pass of `/`, as broken-links probes the links of a page. */
    const probeBye: CheckPlugin = {
      id: 'broken-links',
      listener: false,
      create: (ctx) => ({
        async setup() {},
        async collect() {
          if (new URL(ctx.url).pathname === '/') await ctx.links.check(`${ctx.origin}/bye`);
        },
        async evaluate(): Promise<RawFinding[]> {
          return [];
        },
      }),
    };
    const requestedPaths = (site: TestServer) => site.requests.map((q) => q.url.split('?')[0]);
    const homeSite = () =>
      startServer({
        routes: {
          '/': page('Home', '<a href="/users/sign_out">out</a> <a href="/Account/LogOff">off</a> <a href="/account/delete">delete</a> <a href="/bye">bye</a> <a href="/about">about</a>'),
          '/bye': respond.redirect('/logout'),
          '/about': page('About'),
        },
      });

    /**
     * A crawl of `site` from `startPath`; the page of each of `routes` has a spec that signs in with a state file when
     * `signedIn`. A link is probed with the sign-in of the spec of its own path, so every path the test follows has one.
     */
    const crawl = async (site: TestServer, startPath: string, signedIn: boolean, routes: string[] = [startPath]) => {
      await fresh();
      const stateFile = join(root, 'state.json');
      await writeFile(stateFile, SIGNED_IN);
      const specs = routes.map((route, i) => mkSpec(`s${i}`, `route: ${route}\npurpose: p\n${signedIn ? 'auth: user\n' : ''}status: approved`));
      return executeRun(
        basePlan({ mode: 'crawl', baseURL: site.url, specs, crawl: { startURL: `${site.url}${startPath}`, maxPages: 10, excludes: [], viewports: [1440] } }),
        { checks: [probeBye], log: silentLogger, browser, auth: { storageStatePath: async () => stateFile } },
      );
    };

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

describe('createAuthStates', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ routes: { '/login': respond.cookie('session', 'from-setup', respond.html('<!doctype html><title>l</title><h1>Login</h1>')) } });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  it('runs a .ts setup script when the state file is missing, then reuses the file', async () => {
    const root = await makeTempDir('sj-auth-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(
      join(root, 'smokejumper', 'auth.setup.ts'),
      `export default async ({ page, baseURL }: { page: { goto(u: string): Promise<unknown> }; baseURL: string }) => { await page.goto(baseURL + '/login'); };\n`,
    );
    const config = resolveConfig(
      { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } } },
      root,
      null,
    );
    const states = createAuthStates(config, { browser, baseURL: server.url });
    const path = await states.storageStatePath('user');
    expect(path).toBe(join(root, '.auth', 'user.json'));
    expect(JSON.parse(await readFile(path, 'utf8')).cookies[0]).toMatchObject({ name: 'session', value: 'from-setup' });
    expect(await readdir(join(root, '.auth'))).toEqual(['user.json']);
    server.requests.length = 0;
    expect(await states.storageStatePath('user')).toBe(path);
    expect(server.requests).toEqual([]);
  });

  const SETUP_VISITS_LOGIN = `export default async ({ page, baseURL }: { page: { goto(u: string): Promise<unknown> }; baseURL: string }) => { await page.goto(baseURL + '/login'); };\n`;
  /** A state file written ahead of the run (by hand, or by an earlier run), with the cookie shape Playwright reads. */
  const saveState = async (root: string, mode: number): Promise<string> => {
    await mkdir(join(root, '.auth'), { recursive: true });
    const path = join(root, '.auth', 'user.json');
    await writeFile(path, JSON.stringify({ cookies: [{ name: 'session', value: 'old', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
    await chmod(path, mode);
    return path;
  };

  it('storage state files are written 0600, also when setup runs again', async () => {
    const root = await makeTempDir('sj-auth-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(join(root, 'smokejumper', 'auth.setup.ts'), SETUP_VISITS_LOGIN);
    const config = resolveConfig(
      { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } } },
      root,
      null,
    );
    // the state is created by the setup script: written 0600 from the start
    const created = createAuthStates(config, { browser, baseURL: server.url });
    const path = await created.storageStatePath('user');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    // the refresh rewrites a state that was on disk when the run began
    const states = createAuthStates(config, { browser, baseURL: server.url });
    await states.storageStatePath('user');
    await chmod(path, 0o644);
    expect(await states.refresh('user')).toBe(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(join(root, '.auth'))).toEqual(['user.json']);
  });

  // F12: a state file written before D141, or by hand, kept whatever mode it had; it holds session cookies.
  it('a state file that already exists with a wider mode is tightened to 0600 when it is used', async () => {
    const root = await makeTempDir('sj-auth-');
    const path = await saveState(root, 0o644);
    expect((await stat(path)).mode & 0o777).toBe(0o644); // the setup of this test: really wider
    const config = resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
    const states = createAuthStates(config, { browser, baseURL: server.url });
    expect(await states.storageStatePath('user')).toBe(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8')).cookies[0]).toMatchObject({ name: 'session', value: 'old' }); // content untouched
  });

  it('refresh runs the setup again only once per name, and gives no path when there is no setup script', async () => {
    const root = await makeTempDir('sj-auth-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(join(root, 'smokejumper', 'auth.setup.ts'), SETUP_VISITS_LOGIN);
    const config = resolveConfig(
      {
        baseURL: server.url,
        auth: {
          user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' },
          manual: { storageState: '.auth/manual.json' },
        },
      },
      root,
      null,
    );
    await saveState(root, 0o600); // on disk when the run begins, so a refresh is worth running
    const states = createAuthStates(config, { browser, baseURL: server.url });
    await states.storageStatePath('user');
    server.requests.length = 0;
    const [a, b] = await Promise.all([states.refresh('user'), states.refresh('user')]);
    expect(a).toBe(join(root, '.auth', 'user.json'));
    expect(b).toBe(a);
    expect(await states.refresh('user')).toBe(a);
    expect(server.requests.filter((q) => q.url === '/login')).toHaveLength(1);
    expect(await states.refresh('manual')).toBeNull();
  });

  // F26: a state created by the setup script at the start of the run is as fresh as a sign-in gets; a page that still
  // lands on the login page would run the same script a second time, and a real identity provider sees two sign-ins.
  it('does not run the setup a second time in one run when it just created the state; a state found on disk is refreshed once', async () => {
    const root = await makeTempDir('sj-auth-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(join(root, 'smokejumper', 'auth.setup.ts'), SETUP_VISITS_LOGIN);
    const config = resolveConfig(
      { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } } },
      root,
      null,
    );
    const logins = () => server.requests.filter((q) => q.url === '/login').length;
    server.requests.length = 0;
    const created = createAuthStates(config, { browser, baseURL: server.url });
    const path = await created.storageStatePath('user'); // the file is missing: setup runs
    expect(logins()).toBe(1);
    expect(await created.refresh('user')).toBeNull();
    expect(logins()).toBe(1); // no second sign-in
    // positive control: a state that was already on disk gets its one refresh
    const onDisk = createAuthStates(config, { browser, baseURL: server.url });
    expect(await onDisk.storageStatePath('user')).toBe(path);
    expect(logins()).toBe(1);
    expect(await onDisk.refresh('user')).toBe(path);
    expect(logins()).toBe(2);
  });

  // 2.3 #4: with the state file present the setup script was not looked at until a page reached the login page.
  it('a setup script that does not exist is a ConfigError when the state file exists, before any page runs', async () => {
    const root = await makeTempDir('sj-auth-');
    await saveState(root, 0o600);
    const config = resolveConfig(
      { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/missing.setup.ts' } } },
      root,
      null,
    );
    const states = createAuthStates(config, { browser, baseURL: server.url });
    const error = await states.storageStatePath('user').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe('auth state "user": setup script smokejumper/missing.setup.ts not found');
  });

  it('a missing state file with no setup script names the command that makes one', async () => {
    const root = await makeTempDir('sj-auth-');
    const config = resolveConfig({ baseURL: server.url, auth: { manual: { storageState: '.auth/manual.json' } } }, root, null);
    const error = await createAuthStates(config, { browser, baseURL: server.url })
      .storageStatePath('manual')
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe(
      'auth state "manual": .auth/manual.json does not exist and no setup script is configured. Run smokejumper auth from-chrome manual to save one, or add a setup script',
    );
  });

  it('hasSetup says whether an entry names a script', async () => {
    const root = await makeTempDir('sj-auth-');
    const config = resolveConfig(
      {
        baseURL: server.url,
        auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' }, manual: { storageState: '.auth/manual.json' } },
      },
      root,
      null,
    );
    const states = createAuthStates(config, { browser, baseURL: server.url });
    expect([states.hasSetup?.('user'), states.hasSetup?.('manual')]).toEqual([true, false]);
    expect(() => states.hasSetup?.('admin')).toThrow(ConfigError);
    expect(() => states.hasSetup?.('admin')).toThrow(/unknown auth state "admin"/);
  });

  it('throws ConfigError for an unknown name (listing the keys) and for a missing file without setup', async () => {
    const root = await makeTempDir('sj-auth-');
    const config = resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
    const states = createAuthStates(config, { browser, baseURL: server.url });
    await expect(states.storageStatePath('admin')).rejects.toThrow(/accepted names.*user/);
    await expect(states.storageStatePath('admin')).rejects.toBeInstanceOf(ConfigError);
    await expect(states.storageStatePath('user')).rejects.toThrow(/no setup script/);
  });
});
