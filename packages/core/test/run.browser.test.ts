import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { request as pwRequest, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { buildReport, executeRun, silentLogger, type CheckPlugin, type FlowExecutor, type FlowResult, type Logger, type RawFinding, type ReportMeta, type RunEvent, type RunOutcome, type RunPlan } from '../src/index';
import { STALL_WARNING_PREFIX } from '../src/pass-warnings';
import { page, findingCheck, startRunServers, mkSpecIn, basePlanOf, freshRunDir } from './run-harness';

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
      expect(created).toHaveLength(2); // the second one asks for the icon of the site (D543)
      expect(created.map((o) => o.extraHTTPHeaders)).toEqual([undefined, undefined]);
    });

    // then come the before-load probe of the one page pass (F4, D352) and the request for the icon (D543): both carry the access too
    it('makes two when there is a header (the app origin gets it, any other origin goes through the plain one), and one for the page pass probe', async () => {
      const created = await contextsOf({ headers: { 'x-a': '1' } });
      expect(created.map((o) => o.extraHTTPHeaders)).toEqual([undefined, { 'x-a': '1' }, { 'x-a': '1' }, { 'x-a': '1' }]);
    });

    it('makes two when there is a credential, and one for the page pass probe', async () => {
      const created = await contextsOf({ credentials: { username: 'u', password: 'p' } });
      expect(created.map((o) => o.httpCredentials !== undefined)).toEqual([false, true, true, true]);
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
});
