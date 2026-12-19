import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import type { Browser } from 'playwright';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger, type CheckPlugin, type FlowExecutor, type FlowResult, type Judge, type RunPlan } from '../src/index';

describe('flow pass', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      routes: {
        '/shop': respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>'),
        '/api/ping': respond.json(200, {}),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  const spec = (flows: string, extra = ''): Spec =>
    parseSpec(`---\nroute: /shop\npurpose: p\n${extra}flows:\n${flows}status: approved\n---\n`, '/r/specs/shop.md', '/r').spec;
  const FLOWS = '  - id: buy\n    steps: [Click buy]\n  - id: pay\n    steps: [Click pay]\n';
  const flowResult = (flowId: string, status: FlowResult['status'], error?: string, steps: FlowResult['steps'] = []): FlowResult => ({
    specId: 'shop', route: '/shop', flowId, viewport: 1440, status, attempts: 1, steps, modelCalls: 0, durationMs: 1, ...(error ? { error } : {}),
  });

  const phaseRecorder = (seen: string[]): CheckPlugin => ({
    id: 'console',
    listener: true,
    create: (ctx) => ({
      async setup(page) {
        page.on('request', (r) => {
          if (r.url().endsWith('/api/ping')) seen.push(ctx.phase());
        });
      },
      async collect() {},
      async evaluate() {
        return [];
      },
      warnings: () => [`listener saw ${seen.length} pings`],
    }),
  });
  const nonListener: CheckPlugin = {
    id: 'overflow',
    listener: false,
    create: () => ({
      async setup() {},
      async collect() {
        throw new Error('a page-pass-only check must not run in the flow pass');
      },
      async evaluate() {
        return [];
      },
    }),
  };

  async function run(s: Spec, flows: FlowExecutor, extra: { judge?: Judge; viewports?: number[]; flowViewport?: number; checks?: CheckPlugin[] } = {}) {
    const runDir = await makeTempDir('sj-fp-');
    const plan: RunPlan = {
      mode: 'run', baseURL: server.url, targets: [{ spec: s, url: '/shop', viewports: extra.viewports ?? [375, 1440], flowViewport: extra.flowViewport ?? null }],
      specs: [s], excludes: [], concurrency: 2, devServer: false, runDir, deadline: Date.now() + 60_000,
    };
    const outcome = await executeRun(plan, { checks: extra.checks ?? [], log: silentLogger, browser, flows, ...(extra.judge ? { judge: extra.judge } : {}) });
    return { outcome, runDir };
  }

  it('runs each flow once at the widest viewport on a fresh page, in order, and keeps the results', async () => {
    const order: string[] = [];
    const phases: string[] = [];
    const flows: FlowExecutor = {
      async run(page, input) {
        order.push(input.flow.id);
        input.setPhase(`flow:${input.flow.id}:0`);
        phases.push(`${input.flow.id}:${page.viewportSize()?.width}`);
        await page.evaluate(() => fetch('/api/ping'));
        return flowResult(input.flow.id, 'passed');
      },
    };
    const seen: string[] = [];
    const { outcome, runDir } = await run(spec(FLOWS), flows, { checks: [phaseRecorder(seen), nonListener] });
    expect(order).toEqual(['buy', 'pay']);
    expect(phases).toEqual(['buy:1440', 'pay:1440']);
    expect(outcome.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'passed'], ['pay', 'passed']]);
    expect(seen).toEqual(['flow:buy:0', 'flow:pay:0']);
    const flowPages = outcome.pages.filter((p) => p.kind === 'flows');
    expect(flowPages).toHaveLength(1);
    expect(flowPages[0]).toMatchObject({ viewport: 1440, specId: 'shop', screenshot: 'screenshots/shop@1440-flows.png', requestLog: 'requests/shop@1440-flows.json' });
    expect(existsSync(join(runDir, 'screenshots/shop@1440-flows.png'))).toBe(true);
    expect(outcome.pages.filter((p) => p.kind === 'page').map((p) => p.viewport).sort((a, b) => a - b)).toEqual([375, 1440]);
    // D232: only a page pass saves the page text; the flows entry has none (positive control: both page entries do)
    expect(flowPages[0]!.snapshot).toBeUndefined();
    expect(outcome.pages.filter((p) => p.kind === 'page').map((p) => p.snapshot).sort()).toEqual(['snapshots/shop@1440.yml', 'snapshots/shop@375.yml']);
    expect(existsSync(join(runDir, 'snapshots/shop@1440-flows.yml'))).toBe(false);
    expect(outcome.warnings).toContain('/shop@1440 (flows): listener saw 2 pings');
    expect(outcome.warnings.filter((w) => w.includes('(flows)') && w.includes('page-pass-only'))).toEqual([]);
    // positive control: it did run in both page passes (D203: one line that names both viewports)
    expect(outcome.warnings.filter((w) => w.includes('page-pass-only'))).toEqual([
      '/shop@375,1440: check overflow failed during collect: a page-pass-only check must not run in the flow pass',
    ]);
  });

  it('a flows pass writes transferBytes and contentType and no initiatorType', async () => {
    const flows: FlowExecutor = {
      async run(page, input) {
        await page.evaluate(() => fetch('/api/ping').then((r) => r.text()));
        return flowResult(input.flow.id, 'passed');
      },
    };
    const { outcome, runDir } = await run(spec(FLOWS), flows, { viewports: [1440] });
    const log = JSON.parse(await readFile(join(runDir, 'requests/shop@1440-flows.json'), 'utf8')) as Array<Record<string, unknown>>;
    const document = log.find((e) => e['resourceType'] === 'document');
    expect(document?.['transferBytes']).toBeGreaterThan(0);
    expect(document?.['contentType']).toMatch(/^text\/html/);
    // Resource Timing is joined on page passes only: not even the fetch a flow made carries it (positive control: it was logged and sized)
    const pings = log.filter((e) => String(e['url']).endsWith('/api/ping'));
    expect(pings).toHaveLength(2);
    for (const ping of pings) expect(ping['transferBytes']).toBeGreaterThan(0);
    expect(log.filter((e) => 'initiatorType' in e || 'renderBlocking' in e || 'fromCache' in e)).toEqual([]);
    expect(outcome.pages.filter((p) => p.kind === 'flows').map((p) => p.incomplete)).toEqual([undefined]);
  });

  it('a flows page that was redirected to another origin runs no flow and no check there', async () => {
    const foreign = await startServer({ routes: { '/landing': respond.html('<!doctype html><title>f</title><h1>Foreign</h1>') } });
    const sender = await startServer({ routes: { '/shop': (req, res) => respond.redirect(`${foreign.url}/landing`)(req, res) } });
    try {
      const flowCalls: string[] = [];
      const flows: FlowExecutor = {
        async run(_page, input) {
          flowCalls.push(input.flow.id);
          return flowResult(input.flow.id, 'passed');
        },
      };
      const seen: string[] = [];
      const listener: CheckPlugin = {
        id: 'console',
        listener: true,
        create: () => ({
          async setup() {
            seen.push('setup');
          },
          async collect() {
            seen.push('collect');
          },
          async evaluate() {
            seen.push('evaluate');
            return [];
          },
        }),
      };
      const s = spec(FLOWS);
      const runDir = await makeTempDir('sj-fp-');
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: sender.url, targets: [{ spec: s, url: '/shop', viewports: [1440], flowViewport: null }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
        },
        { checks: [listener], log: silentLogger, browser, flows },
      );
      expect(flowCalls).toEqual([]);
      expect(seen.filter((x) => x !== 'setup')).toEqual([]);
      expect(outcome.findings.filter((f) => f.checkId === 'page').map((f) => [f.target, f.gating])).toEqual([
        ['redirected-offsite', true],
        ['redirected-offsite', true],
      ]); // one from the page pass, one from the flows pass: the report builder merges them
    } finally {
      await foreign.close();
      await sender.close();
    }
  });

  it('a flows page that a script sends to /login after load runs no flow and gates (D141)', async () => {
    const sender = await startServer({
      routes: {
        '/shop': respond.html(
          '<!doctype html><html lang="en"><title>s</title><body><h1>Shop</h1><script>setTimeout(() => { location.replace("/login"); }, 100);</script></body></html>',
        ),
        '/login': respond.html('<!doctype html><title>l</title><h1>Login</h1>'),
      },
    });
    try {
      const flowCalls: string[] = [];
      const flows: FlowExecutor = {
        async run(_page, input) {
          flowCalls.push(input.flow.id);
          return flowResult(input.flow.id, 'passed');
        },
      };
      const s = spec(FLOWS);
      const runDir = await makeTempDir('sj-fp-');
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: sender.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
        },
        { checks: [], log: silentLogger, browser, flows },
      );
      expect(flowCalls).toEqual([]);
      expect(outcome.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-to-login', true]]);
    } finally {
      await sender.close();
    }
  });

  it.each([
    ['names the command when the state has no setup script', false, true],
    ['adds nothing when the state has one', true, false],
  ])('a flows page sent to /login %s', async (_name, hasSetup, expected) => {
    const sender = await startServer({
      routes: {
        '/shop': (req, res) => respond.redirect('/login')(req, res),
        '/login': respond.html('<!doctype html><title>l</title><h1>Login</h1>'),
      },
    });
    try {
      const s = spec(FLOWS, 'auth: user\n');
      const runDir = await makeTempDir('sj-fp-');
      const statePath = join(runDir, 'user.json');
      await writeFile(statePath, JSON.stringify({ cookies: [], origins: [] }));
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: sender.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
        },
        {
          checks: [],
          log: silentLogger,
          browser,
          flows: { run: async (_page, input) => flowResult(input.flow.id, 'passed') },
          auth: { storageStatePath: async () => statePath, hasSetup: () => hasSetup },
        },
      );
      expect(outcome.findings.map((f) => f.target)).toEqual(['redirected-to-login']);
      expect(outcome.findings[0]!.message.endsWith('Run smokejumper auth from-chrome user to sign in again.')).toBe(expected);
    } finally {
      await sender.close();
    }
  });

  it('a flows page whose first load drops and whose retry loads runs the flows and raises nothing (D139)', async () => {
    let hits = 0;
    const html = respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>');
    const flaky = await startServer({
      routes: {
        '/shop': (req, res) => {
          hits++;
          if (hits === 1) {
            req.socket.destroy();
            return;
          }
          html(req, res);
        },
      },
    });
    try {
      const flowCalls: string[] = [];
      const flows: FlowExecutor = {
        async run(_page, input) {
          flowCalls.push(input.flow.id);
          return flowResult(input.flow.id, 'passed');
        },
      };
      // A listener check that turns any failed request it saw into a finding: the discarded attempt's must not reach it.
      const failedRequests: CheckPlugin = {
        id: 'failed-requests',
        listener: true,
        create: () => {
          let failed = 0;
          return {
            async setup(page) {
              page.on('requestfailed', () => failed++);
            },
            async collect() {},
            async evaluate() {
              return failed === 0 ? [] : [{ checkId: 'failed-requests', target: 'x', severity: 'high', gating: true, message: `${failed} failed` }];
            },
          };
        },
      };
      const s = spec(FLOWS);
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: flaky.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-fp-'), deadline: Date.now() + 60_000,
        },
        { checks: [failedRequests], log: silentLogger, browser, flows },
      );
      expect(hits).toBe(2);
      expect(flowCalls).toEqual(['buy', 'pay']);
      expect(outcome.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'passed'], ['pay', 'passed']]);
      expect(outcome.findings).toEqual([]);
      expect(outcome.warnings.filter((w) => w.includes('navigation failed'))).toEqual([]);
      // the retry is visible: the report shows the page was flaky (D139)
      expect(outcome.warnings).toHaveLength(1);
      expect(outcome.warnings[0]!.startsWith(`/shop@1440 (flows): navigation to ${flaky.url}/shop failed once and succeeded on the retry: `)).toBe(true);
    } finally {
      await flaky.close();
    }
  });

  it('a flow pass that cannot load records every flow as error, runs none, and adds no flow finding', async () => {
    const gone = await startServer({ routes: {} });
    const deadUrl = gone.url;
    await gone.close();
    const flowCalls: string[] = [];
    const flows: FlowExecutor = {
      async run(_page, input) {
        flowCalls.push(input.flow.id);
        return flowResult(input.flow.id, 'passed');
      },
    };
    const s = spec(FLOWS);
    const runDir = await makeTempDir('sj-fp-');
    const outcome = await executeRun(
      {
        mode: 'run', baseURL: deadUrl, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
        specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
      },
      { checks: [], log: silentLogger, browser, flows },
    );
    expect(flowCalls).toEqual([]);
    expect(outcome.flows.map((f) => [f.specId, f.route, f.flowId, f.viewport, f.status, f.attempts, f.steps, f.modelCalls])).toEqual([
      ['shop', '/shop', 'buy', 1440, 'error', 0, [], 0],
      ['shop', '/shop', 'pay', 1440, 'error', 0, [], 0],
    ]);
    expect(outcome.flows.every((f) => /did not load/.test(f.error ?? ''))).toBe(true);
    expect(outcome.findings.map((f) => [f.checkId, f.target])).toEqual([['page', 'unreachable']]);
    expect(outcome.findings[0]!.details).toEqual({ kind: 'unreachable' });
  });

  it('a flows page sent to another origin records every flow as error too', async () => {
    const foreign = await startServer({ routes: { '/landing': respond.html('<!doctype html><title>f</title><h1>Foreign</h1>') } });
    const sender = await startServer({ routes: { '/shop': (req, res) => respond.redirect(`${foreign.url}/landing`)(req, res) } });
    try {
      const flows: FlowExecutor = { async run(_p, input) { return flowResult(input.flow.id, 'passed'); } };
      const s = spec(FLOWS);
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: sender.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-fp-'), deadline: Date.now() + 60_000,
        },
        { checks: [], log: silentLogger, browser, flows },
      );
      expect(outcome.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'error'], ['pay', 'error']]);
      expect(outcome.flows.every((f) => /another origin/.test(f.error ?? ''))).toBe(true);
      expect(outcome.findings.map((f) => [f.checkId, f.target])).toEqual([['page', 'redirected-offsite']]);
    } finally {
      await foreign.close();
      await sender.close();
    }
  });

  it('turns a failed flow into a high, gating finding with source flow and the failing step in the target', async () => {
    const flows: FlowExecutor = {
      async run(_page, input) {
        return input.flow.id === 'buy'
          ? flowResult('buy', 'failed', 'step 1 ("Click buy") failed: nothing', [{ index: 0, text: 'a', status: 'passed' }, { index: 1, text: 'b', status: 'failed', error: 'x' }])
          : flowResult('pay', 'error', 'boom');
      },
    };
    const { outcome } = await run(spec(FLOWS), flows);
    const flowFindings = outcome.findings.filter((f) => f.checkId === 'flow');
    expect(flowFindings.map((f) => [f.target, f.severity, f.gating, f.specId, f.evidence.specFile])).toEqual([
      ['flow:buy:1', 'high', true, 'shop', 'specs/shop.md'],
      ['flow:pay:0', 'high', true, 'shop', 'specs/shop.md'],
    ]);
    expect(flowFindings[0]!.message).toContain('Flow "buy" failed');
    expect(flowFindings[0]!.evidence.trace).toBe('traces/shop@1440-flows.zip');
  });

  it('a listener check that throws marks the flows page incomplete and leaves the passing listener complete (D140)', async () => {
    const throwing = (id: CheckPlugin['id'], where: 'collect' | 'evaluate' | 'never'): CheckPlugin => ({
      id,
      listener: true,
      create: () => ({
        async setup() {},
        async collect() {
          if (where === 'collect') throw new Error('boom');
        },
        async evaluate() {
          if (where === 'evaluate') throw new Error('boom');
          return [];
        },
      }),
    });
    const flows: FlowExecutor = { async run(_p, input) { return flowResult(input.flow.id, 'passed'); } };
    const checks = [throwing('console', 'collect'), throwing('failed-requests', 'evaluate'), throwing('duplicate-requests', 'never')];
    const { outcome } = await run(spec(FLOWS), flows, { checks });
    const flowsPage = outcome.pages.find((p) => p.kind === 'flows')!;
    expect(flowsPage.incomplete).toEqual(['console', 'failed-requests']);
    expect(outcome.warnings.join('\n')).toContain('failed-requests failed during evaluate');
  });

  it('a flows page whose listener checks all complete has no incomplete list (D140)', async () => {
    const flows: FlowExecutor = { async run(_p, input) { return flowResult(input.flow.id, 'passed'); } };
    const { outcome } = await run(spec(FLOWS), flows, { checks: [phaseRecorder([])] });
    expect(outcome.pages.filter((p) => p.kind === 'flows').map((p) => p.incomplete)).toEqual([undefined]);
  });

  it('a listener check that throws in setup or warnings marks the flows page incomplete and the run goes on (D140)', async () => {
    const throwing = (id: CheckPlugin['id'], where: 'setup' | 'warnings'): CheckPlugin => ({
      id,
      listener: true,
      create: () => ({
        async setup() {
          if (where === 'setup') throw new Error('setup boom\nsecond line');
        },
        async collect() {},
        async evaluate() {
          return [{ checkId: id, target: 'x', severity: 'high', gating: true, message: `${id} ran` }];
        },
        warnings: () => {
          if (where === 'warnings') throw new Error('warnings boom\nsecond line');
          return [];
        },
      }),
    });
    const ran: string[] = [];
    const flows: FlowExecutor = { async run(_p, input) { ran.push(input.flow.id); return flowResult(input.flow.id, 'passed'); } };
    const { outcome } = await run(spec(FLOWS), flows, { checks: [throwing('console', 'setup'), throwing('failed-requests', 'warnings')], viewports: [], flowViewport: 1440 });
    const flowsPage = outcome.pages.find((p) => p.kind === 'flows')!;
    expect([...(flowsPage.incomplete ?? [])].sort()).toEqual(['console', 'failed-requests']);
    expect(ran).toEqual(['buy', 'pay']);
    expect(outcome.warnings.filter((w) => w.includes('failed during')).sort()).toEqual([
      '/shop@1440 (flows): check console failed during setup: setup boom',
      '/shop@1440 (flows): check failed-requests failed during warnings: warnings boom',
    ]);
    // the listener whose setup was fine still reports its finding; the one whose setup threw is not evaluated
    expect(outcome.findings.filter((f) => f.checkId !== 'page').map((f) => f.checkId)).toEqual(['failed-requests']);
  });

  it('a failed-setup retry attempt marks the flows page incomplete too (the first goto dropped)', async () => {
    let hits = 0;
    const html = respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>');
    const flaky = await startServer({
      routes: {
        '/shop': (req, res) => {
          hits++;
          if (hits === 1) {
            req.socket.destroy();
            return;
          }
          html(req, res);
        },
      },
    });
    try {
      let created = 0;
      const check: CheckPlugin = {
        id: 'console',
        listener: true,
        create: () => {
          const attempt = ++created;
          return {
            async setup() {
              if (attempt === 2) throw new Error('retry setup boom');
            },
            async collect() {},
            async evaluate() {
              return [];
            },
          };
        },
      };
      const flows: FlowExecutor = { async run(_p, input) { return flowResult(input.flow.id, 'passed'); } };
      const s = spec(FLOWS);
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: flaky.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-fp-'), deadline: Date.now() + 60_000,
        },
        { checks: [check], log: silentLogger, browser, flows },
      );
      expect(outcome.pages.find((p) => p.kind === 'flows')!.incomplete).toEqual(['console']);
      expect(outcome.warnings).toContain('/shop@1440 (flows): check console failed during setup: retry setup boom');
      expect(outcome.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'passed'], ['pay', 'passed']]);
    } finally {
      await flaky.close();
    }
  });

  it('a failed expectation names the step index after the last step; skipped and healed flows raise nothing', async () => {
    const flows: FlowExecutor = {
      async run(_page, input) {
        if (input.flow.id === 'buy') {
          return { ...flowResult('buy', 'failed', 'expectation not met', [{ index: 0, text: 'a', status: 'passed' }]), expect: { text: 'e', status: 'failed' } };
        }
        return flowResult('pay', 'skipped-no-model');
      },
    };
    const { outcome } = await run(spec(FLOWS), flows);
    expect(outcome.findings.map((f) => f.target)).toEqual(['flow:buy:1']);
    expect(outcome.budgetExhausted).toBe(false);
  });

  describe('a flow that clicks a sign-out link in a signed-in pass (the guard stops it)', () => {
    const SIGNED_IN = `${JSON.stringify({ cookies: [{ name: 'sj_session', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`;
    const SIGN_OUT_FLOW = '  - id: leave\n    steps: [Click Sign out]\n    expect: shows the login page\n';
    let site: TestServer;
    beforeAll(async () => {
      site = await startServer({
        routes: {
          '/shop': respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1><a id="out" href="/users/sign_out">Sign out</a></main></body></html>'),
          '/users/sign_out': respond.html('<!doctype html><html lang="en"><title>login</title><body><h1>Login</h1></body></html>'),
        },
      });
    });
    afterAll(async () => {
      await site.close();
    });

    /**
     * A flow that clicks the sign-out link and, as a real executor does when the page did not change, fails its expectation.
     * `noWaitAfter`: Playwright's click waits for a navigation that the 204 answer never commits, until its timeout.
     */
    const clickSignOut: FlowExecutor = {
      async run(page, input) {
        await Promise.all([page.waitForResponse((r) => r.url().endsWith('/users/sign_out')), page.click('#out', { noWaitAfter: true })]);
        return flowResult(input.flow.id, 'failed', 'expectation "shows the login page" not met');
      },
    };

    async function runSigned(auth: boolean) {
      const runDir = await makeTempDir('sj-fp-so-');
      const stateFile = join(runDir, 'state.json');
      await writeFile(stateFile, SIGNED_IN);
      const s = spec(SIGN_OUT_FLOW, auth ? 'auth: user\n' : '');
      const plan: RunPlan = {
        mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [1440], flowViewport: null }],
        specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
      };
      site.requests.length = 0;
      return executeRun(plan, { checks: [], log: silentLogger, browser, flows: clickSignOut, auth: { storageStatePath: async () => stateFile } });
    }

    it('says in the flow finding that signed-in safety did not send the click, and names the path', async () => {
      const outcome = await runSigned(true);
      expect(site.requests.map((q) => q.url)).not.toContain('/users/sign_out'); // the guard held
      expect(site.requests.map((q) => q.url)).toContain('/shop'); // positive control: the pass ran
      const finding = outcome.findings.find((f) => f.checkId === 'flow')!;
      expect(finding.gating).toBe(true);
      expect(finding.message).toContain('Flow "leave" failed: expectation "shows the login page" not met');
      expect(finding.message).toContain('signed-in safety did not send a request to /users/sign_out');
      expect(finding.message).toContain('a flow cannot sign out of a signed-in run');
    });

    it('adds no second hint to a flow whose own error already says the guard stopped the step', async () => {
      const stoppedStep: FlowExecutor = {
        async run(page, input) {
          await Promise.all([page.waitForResponse((r) => r.url().endsWith('/users/sign_out')), page.click('#out', { noWaitAfter: true })]);
          return flowResult(input.flow.id, 'failed', 'step 0 ("Click Sign out") failed: signed-in safety did not send a request to /users/sign_out: stopped');
        },
      };
      const runDir = await makeTempDir('sj-fp-so2-');
      const stateFile = join(runDir, 'state.json');
      await writeFile(stateFile, SIGNED_IN);
      const s = spec(SIGN_OUT_FLOW, 'auth: user\n');
      const plan: RunPlan = {
        mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [1440], flowViewport: null }],
        specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
      };
      const outcome = await executeRun(plan, { checks: [], log: silentLogger, browser, flows: stoppedStep, auth: { storageStatePath: async () => stateFile } });
      const finding = outcome.findings.find((f) => f.checkId === 'flow')!;
      expect(finding.message).toBe('Flow "leave" failed: step 0 ("Click Sign out") failed: signed-in safety did not send a request to /users/sign_out: stopped');
    });

    it('gives no hint when the same flow runs anonymously and nothing was stopped (control)', async () => {
      const outcome = await runSigned(false);
      expect(site.requests.map((q) => q.url)).toContain('/users/sign_out'); // the click went through
      const finding = outcome.findings.find((f) => f.checkId === 'flow')!;
      expect(finding.message).toBe('Flow "leave" failed: expectation "shows the login page" not met');
    });
  });

  it('runs the judge once per spec after the flows, and records skipped-budget as an exhausted budget', async () => {
    const calls: string[] = [];
    const flows: FlowExecutor = { async run(_p, input) { calls.push(`flow:${input.flow.id}`); return flowResult(input.flow.id, 'skipped-budget'); } };
    const judge: Judge = {
      async judge(_page, input) {
        calls.push('judge');
        return [{ specId: input.spec.id, route: '/shop', invariant: 'Totals add up', verdict: 'fail', reason: 'no', evidence: {} }];
      },
      warnings: () => ['judge note'],
    };
    const { outcome } = await run(spec(FLOWS, 'invariants:\n  - Totals add up\n'), flows, { judge });
    expect(calls).toEqual(['flow:buy', 'flow:pay', 'judge']);
    expect(outcome.judgments.map((j) => [j.invariant, j.verdict])).toEqual([['Totals add up', 'fail']]);
    expect(outcome.budgetExhausted).toBe(true);
    expect(outcome.warnings).toContain('judge note');
  });

  it('judges the spec page as loaded, not wherever the flows left the browser (found with a real model)', async () => {
    const seen: string[] = [];
    const flows: FlowExecutor = {
      async run(page, input) {
        await page.goto(`${server.url}/api/ping`); // a flow that ends on another page, like a confirmation page
        return flowResult(input.flow.id, 'passed');
      },
    };
    const judge: Judge = { async judge(page) { seen.push(new URL(page.url()).pathname); return []; } };
    await run(spec(FLOWS, 'invariants:\n  - Totals add up\n'), flows, { judge });
    expect(seen).toEqual(['/shop']);
  });

  describe('the judge reload after the flows is classified like the first load (D135)', () => {
    // /shop answers until a flow sets the `signedout` cookie; then it sends the browser to /login (same origin)
    const shopServer = () =>
      startServer({
        routes: {
          '/shop': (req, res) => {
            if (/(^|;\s*)signedout=1/.test(req.headers.cookie ?? '')) return respond.redirect('/login')(req, res);
            respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>')(req, res);
          },
          '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>'),
        },
      });
    const runOn = async (site: TestServer, flows: FlowExecutor, judge: Judge) => {
      const s = spec(FLOWS, 'invariants:\n  - Totals add up\n');
      return executeRun(
        {
          mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-fp-'), deadline: Date.now() + 60_000,
        },
        { checks: [], log: silentLogger, browser, flows, judge },
      );
    };

    it('does not judge the login page a flow that signs out leaves behind, and says so', async () => {
      const site = await shopServer();
      try {
        const judged: string[] = [];
        const judge: Judge = { async judge(page) { judged.push(new URL(page.url()).pathname); return []; } };
        const flows: FlowExecutor = {
          async run(page, input) {
            if (input.flow.id === 'pay') await page.evaluate(() => { document.cookie = 'signedout=1; path=/'; });
            return flowResult(input.flow.id, 'passed');
          },
        };
        const outcome = await runOn(site, flows, judge);
        expect(judged).toEqual([]);
        expect(outcome.judgments).toEqual([]);
        expect(outcome.warnings).toEqual([
          '/shop@1440 (flows): judge skipped for shop: after the flows the page was sent to /login (redirected-to-login)',
        ]);
        // the flows ran on the right page, so the skip adds no finding
        expect(outcome.findings).toEqual([]);
        expect(outcome.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'passed'], ['pay', 'passed']]);
      } finally {
        await site.close();
      }
    });

    // Mcore4 review #1: when the reload throws, the browser still stands where the flows left it (a login or a
    // confirmation page), and judging that page is the F16 failure
    it('does not judge the page the flows left when the reload fails, and records the skip', async () => {
      const left = '<!doctype html><html lang="en"><title>c</title><body><main><h1>Confirmation</h1></main></body></html>';
      const site = await startServer({
        routes: {
          // the connection is dropped once a flow has set the cookie, so the judge's `page.goto` throws
          '/shop': (req, res) => {
            if (/(^|;\s*)dropreload=1/.test(req.headers.cookie ?? '')) return void req.socket.destroy();
            respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>')(req, res);
          },
          '/confirmation': respond.html(left),
        },
      });
      try {
        const judged: string[] = [];
        const judge: Judge = { async judge(page) { judged.push(new URL(page.url()).pathname); return []; } };
        const flows: FlowExecutor = {
          async run(page, input) {
            if (input.flow.id === 'pay') {
              await page.goto(`${site.url}/confirmation`);
              await page.evaluate(() => { document.cookie = 'dropreload=1; path=/'; });
            }
            return flowResult(input.flow.id, 'passed');
          },
        };
        const outcome = await runOn(site, flows, judge);
        expect(judged).toEqual([]);
        expect(outcome.judgments).toEqual([]);
        // exactly one judge warning: the skip. The browser stands on a Chromium error document after the failed reload,
        // and the end-of-pass screenshot of it fails in about a quarter of the runs (measured: 11 of 40,
        // "Protocol error (Page.captureScreenshot)"), so that one warning may or may not follow. No other warning may.
        const isScreenshotWarning = (w: string) => w.startsWith('/shop@1440 (flows): screenshot failed: ');
        expect(outcome.warnings.filter((w) => !isScreenshotWarning(w)), JSON.stringify(outcome.warnings)).toEqual([
          expect.stringContaining(`/shop@1440 (flows): judge skipped for shop: could not reload ${site.url}/shop after the flows: page.goto: net::ERR_`),
        ]);
        expect(outcome.warnings.filter(isScreenshotWarning).length).toBeLessThanOrEqual(1);
        expect(outcome.findings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('judges the reloaded spec page once when the flows do not sign out (positive control)', async () => {
      const site = await shopServer();
      try {
        const judged: string[] = [];
        const judge: Judge = { async judge(page) { judged.push(new URL(page.url()).pathname); return []; } };
        const flows: FlowExecutor = { async run(_p, input) { return flowResult(input.flow.id, 'passed'); } };
        const outcome = await runOn(site, flows, judge);
        expect(judged).toEqual(['/shop']);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });
  });

  it('skips the judge for a spec with no invariants and the whole flow pass after the deadline', async () => {
    let judged = 0;
    const judge: Judge = { async judge() { judged++; return []; } };
    const flows: FlowExecutor = { async run(_p, i) { return flowResult(i.flow.id, 'passed'); } };
    await run(spec(FLOWS), flows, { judge });
    expect(judged).toBe(0);

    const s = spec(FLOWS);
    const runDir = await makeTempDir('sj-fp-');
    server.requests.length = 0;
    const late = await executeRun(
      { mode: 'run', baseURL: server.url, targets: [{ spec: s, url: '/shop', viewports: [1440], flowViewport: null }], specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() - 1 },
      { checks: [], log: silentLogger, browser, flows },
    );
    expect(late.pages.map((p) => [p.kind, p.skipped])).toEqual([['flows', 'time'], ['page', 'time']]);
    expect(late.budgetExhausted).toBe(true);
    expect(server.requests).toEqual([]);
  });

  it('does not run flows in crawl mode or when no executor is given', async () => {
    let ran = 0;
    const flows: FlowExecutor = { async run(_p, i) { ran++; return flowResult(i.flow.id, 'passed'); } };
    const s = spec(FLOWS);
    const runDir = await makeTempDir('sj-fp-');
    const crawl = await executeRun(
      { mode: 'crawl', baseURL: server.url, targets: [], specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000, crawl: { startURL: `${server.url}/shop`, maxPages: 3, excludes: [], viewports: [1440] } },
      { checks: [], log: silentLogger, browser, flows },
    );
    expect(ran).toBe(0);
    expect(crawl.flows).toEqual([]);
    const { outcome } = await run(s, undefined as never);
    expect(outcome.flows).toEqual([]);
  });

  // D236 (1): with no model verdict, the judge's input (the screenshot and the snapshot of the reloaded spec page) is saved
  // for a coding agent's own model
  describe('the judge input saved for an agent when no model judged the spec', () => {
    const FLOW_NEXT = '  - id: next\n    steps: [Click Next]\n';
    const INVARIANTS = 'invariants:\n  - Totals add up\n';
    const SHOP_HTML =
      '<!doctype html><html lang="en"><title>s</title><body><main><h1 id="h">Shop heading</h1>' +
      '<button id="next" onclick="document.getElementById(\'h\').textContent=\'Flow only text\'">Next</button></main></body></html>';
    const afterClick: string[] = [];
    // the flow changes the page text; the judge reload then brings the original text back
    const clickNext: FlowExecutor = {
      async run(page, input) {
        await page.click('#next');
        afterClick.push((await page.textContent('#h')) ?? '');
        return flowResult(input.flow.id, 'passed');
      },
    };
    const runOnShop = async (
      site: TestServer,
      deps: { judge?: Judge; captureJudgeInputs?: boolean },
      flows: FlowExecutor = clickNext,
    ) => {
      const s = spec(FLOW_NEXT, INVARIANTS);
      const runDir = await makeTempDir('sj-fp-');
      afterClick.length = 0;
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
        },
        { checks: [], log: silentLogger, browser, flows, ...deps },
      );
      return { outcome, runDir };
    };
    const shop = () => startServer({ routes: { '/shop': respond.html(SHOP_HTML), '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>') } });
    const verdictJudge = (verdict: 'pass' | 'skipped-budget'): Judge => ({
      async judge(_page, input) {
        return [{ specId: input.spec.id, route: '/shop', invariant: 'Totals add up', verdict, reason: 'ok', evidence: {} }];
      },
    });

    it('saves the post-flow screenshot and the reloaded page text with reason "no model" when there is no judge and capture is on', async () => {
      const site = await shop();
      try {
        const { outcome, runDir } = await runOnShop(site, { captureJudgeInputs: true });
        expect(outcome.judgeInputs).toEqual([
          {
            specId: 'shop', route: '/shop', url: `${site.url}/shop`, viewport: 1440,
            screenshot: 'screenshots/shop-judge.png', snapshot: 'snapshots/shop-judge.yml', reason: 'no model',
          },
        ]);
        expect(existsSync(join(runDir, 'screenshots/shop-judge.png'))).toBe(true);
        const snapshot = await readFile(join(runDir, 'snapshots/shop-judge.yml'), 'utf8');
        // the page after the reload, not the page the flow left
        expect(snapshot).toContain('Shop heading');
        expect(snapshot).not.toContain('Flow only text');
        // positive control: the flow ran and did change the text before the reload
        expect(afterClick).toEqual(['Flow only text']);
        expect(outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(outcome.warnings).toEqual([]);
        expect(outcome.judgments).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('redacts a credential in the saved page text', async () => {
      const site = await startServer({
        routes: { '/shop': respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1><a href="https://alice:hunter2pass@example.com/x">Docs link</a></main></body></html>') },
      });
      try {
        const { outcome, runDir } = await runOnShop(site, { captureJudgeInputs: true }, { async run(_p, input) { return flowResult(input.flow.id, 'passed'); } });
        expect(outcome.judgeInputs).toHaveLength(1);
        const snapshot = await readFile(join(runDir, 'snapshots/shop-judge.yml'), 'utf8');
        // positive control: the link is in the text, the password is not
        expect(snapshot).toContain('Docs link');
        expect(snapshot).not.toContain('hunter2pass');
      } finally {
        await site.close();
      }
    });

    it('captures nothing with capture off', async () => {
      const site = await shop();
      try {
        const { outcome, runDir } = await runOnShop(site, {});
        expect(outcome.judgeInputs).toEqual([]);
        expect(existsSync(join(runDir, 'screenshots/shop-judge.png'))).toBe(false);
        expect(existsSync(join(runDir, 'snapshots/shop-judge.yml'))).toBe(false);
        expect(outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(afterClick).toEqual(['Flow only text']);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('captures nothing when the judge returned model verdicts', async () => {
      const site = await shop();
      try {
        const { outcome, runDir } = await runOnShop(site, { judge: verdictJudge('pass'), captureJudgeInputs: true });
        expect(outcome.judgments.map((j) => j.verdict)).toEqual(['pass']);
        expect(outcome.judgeInputs).toEqual([]);
        expect(existsSync(join(runDir, 'snapshots/shop-judge.yml'))).toBe(false);
        expect(outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('captures with reason "budget" when the judge returned skipped-budget', async () => {
      const site = await shop();
      try {
        const { outcome } = await runOnShop(site, { judge: verdictJudge('skipped-budget'), captureJudgeInputs: true });
        expect(outcome.judgments.map((j) => j.verdict)).toEqual(['skipped-budget']);
        expect(outcome.judgeInputs.map((j) => [j.specId, j.reason])).toEqual([['shop', 'budget']]);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('captures nothing when the reload after the flows lands on the login page, and says so', async () => {
      const site = await startServer({
        routes: {
          '/shop': (req, res) => {
            if (/(^|;\s*)signedout=1/.test(req.headers.cookie ?? '')) return respond.redirect('/login')(req, res);
            respond.html(SHOP_HTML)(req, res);
          },
          '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>'),
        },
      });
      try {
        const flows: FlowExecutor = {
          async run(page, input) {
            await page.evaluate(() => { document.cookie = 'signedout=1; path=/'; });
            return flowResult(input.flow.id, 'passed');
          },
        };
        const { outcome, runDir } = await runOnShop(site, { captureJudgeInputs: true }, flows);
        expect(outcome.judgeInputs).toEqual([]);
        expect(existsSync(join(runDir, 'snapshots/shop-judge.yml'))).toBe(false);
        expect(outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(outcome.warnings).toEqual([
          // no judge existed in this run, so the warning does not say one was skipped
          '/shop@1440 (flows): judge input not saved for shop: after the flows the page was sent to /login (redirected-to-login)',
        ]);
      } finally {
        await site.close();
      }
    });

    it('a reload that answers 500 adds no finding and does not change the flows page evidence, and the input is still saved', async () => {
      // /shop answers 200 until a flow sets the `flowdone` cookie, then 500 (an order page, say, that fails with a full cart)
      const site = await startServer({
        routes: {
          '/shop': (req, res) => {
            if (/(^|;\s*)flowdone=1/.test(req.headers.cookie ?? '')) {
              res.statusCode = 500;
              res.setHeader('content-type', 'text/html');
              return void res.end('<!doctype html><html lang="en"><title>e</title><body><main><h1>Server error</h1></main></body></html>');
            }
            respond.html(SHOP_HTML)(req, res);
          },
        },
      });
      // a listener check like failed-requests: a finding for every response of 400 or more
      const failed: string[] = [];
      const failedRequests: CheckPlugin = {
        id: 'failed-requests',
        listener: true,
        create: () => ({
          async setup(page) {
            page.on('response', (r) => {
              if (r.status() >= 400) failed.push(`${r.status()} ${new URL(r.url()).pathname}`);
            });
          },
          async collect() {},
          async evaluate() {
            return failed.map((target) => ({ checkId: 'failed-requests' as const, severity: 'high' as const, gating: true, message: `GET ${target}`, target }));
          },
        }),
      };
      const flows: FlowExecutor = {
        async run(page, input) {
          await page.evaluate(() => { document.cookie = 'flowdone=1; path=/'; });
          return flowResult(input.flow.id, 'passed');
        },
      };
      const runWith = async (deps: { judge?: Judge; captureJudgeInputs?: boolean }) => {
        failed.length = 0;
        const s = spec(FLOW_NEXT, INVARIANTS);
        const runDir = await makeTempDir('sj-fp-');
        const outcome = await executeRun(
          {
            mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
            specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
          },
          { checks: [failedRequests], log: silentLogger, browser, flows, ...deps },
        );
        return { outcome, runDir };
      };
      try {
        const off = await runWith({});
        const on = await runWith({ captureJudgeInputs: true });
        expect(off.outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(off.outcome.findings).toEqual([]);
        expect(on.outcome.findings).toEqual(off.outcome.findings);
        expect(on.outcome.findings.map((f) => f.target)).toEqual([]);
        // the end-of-pass screenshot of the flows page is taken before the reload: it is the page the flow left
        expect(on.outcome.pages.find((p) => p.kind === 'flows')?.screenshot).toBe('screenshots/shop@1440-flows.png');
        expect(on.outcome.judgeInputs.map((j) => [j.specId, j.reason])).toEqual([['shop', 'no model']]);
        expect(await readFile(join(on.runDir, 'snapshots/shop-judge.yml'), 'utf8')).toContain('Server error');
        expect(on.outcome.warnings).toEqual([]);
        // and the check was live during the reload: it saw the 500, after its findings were taken
        expect(failed).toEqual(['500 /shop']);
        // positive control: the check does turn a 500 it sees before its findings are taken into a finding (the order of
        // a run with a judge, which reloads before the checks evaluate, unchanged by D236)
        const judged = await runWith({ judge: { async judge() { return []; } } });
        expect(judged.outcome.findings.map((f) => f.target)).toEqual(['500 /shop']);
      } finally {
        await site.close();
      }
    });

    it('a judge that throws leaves a "call failed" entry and a warning', async () => {
      const site = await shop();
      try {
        const judge: Judge = { async judge() { throw new Error('screenshot blew up\nsecond line'); } };
        const { outcome } = await runOnShop(site, { judge, captureJudgeInputs: true });
        expect(outcome.judgments).toEqual([]);
        expect(outcome.judgeInputs.map((j) => [j.specId, j.reason])).toEqual([['shop', 'call failed']]);
        expect(outcome.warnings).toEqual(['/shop@1440 (flows): judge failed for shop: screenshot blew up']);
      } finally {
        await site.close();
      }
    });
  });

  describe('a spec with invariants and no flows (D236)', () => {
    const FLOWLESS = (invariants = 'invariants:\n  - Totals add up\n'): Spec =>
      parseSpec(`---\nroute: /shop\npurpose: p\n${invariants}status: approved\n---\n`, '/r/specs/shop.md', '/r').spec;
    const runFlowless = async (site: TestServer, deps: { judge?: Judge; captureJudgeInputs?: boolean }, s = FLOWLESS()) => {
      const runDir = await makeTempDir('sj-fp-');
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [375, 1440], flowViewport: null }],
          specs: [s], excludes: [], concurrency: 2, devServer: false, runDir, deadline: Date.now() + 60_000,
        },
        { checks: [], log: silentLogger, browser, flows: { async run(_p, i) { return flowResult(i.flow.id, 'passed'); } }, ...deps },
      );
      return { outcome, runDir };
    };
    const okPage = '<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop heading</h1></main></body></html>';

    it('points its judge input at the page pass screenshot and snapshot of the widest viewport', async () => {
      const site = await startServer({ routes: { '/shop': respond.html(okPage) } });
      try {
        const { outcome, runDir } = await runFlowless(site, { captureJudgeInputs: true });
        expect(outcome.judgeInputs).toEqual([
          {
            specId: 'shop', route: '/shop', url: `${site.url}/shop`, viewport: 1440,
            screenshot: 'screenshots/shop@1440.png', snapshot: 'snapshots/shop@1440.yml', reason: 'no model',
          },
        ]);
        expect(existsSync(join(runDir, 'screenshots/shop@1440.png'))).toBe(true);
        expect(await readFile(join(runDir, 'snapshots/shop@1440.yml'), 'utf8')).toContain('Shop heading');
        // positive control: both page passes ran; no extra file was written for the input
        expect(outcome.pages.map((p) => [p.kind, p.viewport]).sort((a, b) => (a[1] as number) - (b[1] as number))).toEqual([['page', 375], ['page', 1440]]);
        expect(existsSync(join(runDir, 'screenshots/shop-judge.png'))).toBe(false);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('has no entry when capture is off, when a judge exists, or when the spec has no invariants', async () => {
      const site = await startServer({ routes: { '/shop': respond.html(okPage) } });
      try {
        const off = await runFlowless(site, {});
        const passJudge: Judge = { async judge(_p, i) { return [{ specId: i.spec.id, route: '/shop', invariant: 'Totals add up', verdict: 'pass', reason: 'ok', evidence: {} }]; } };
        const judged = await runFlowless(site, { judge: passJudge, captureJudgeInputs: true });
        const none = await runFlowless(site, { captureJudgeInputs: true }, FLOWLESS(''));
        expect(off.outcome.judgeInputs).toEqual([]);
        expect(judged.outcome.judgeInputs).toEqual([]);
        expect(none.outcome.judgeInputs).toEqual([]);
        // positive control: the same run with capture on and no judge does save the entry
        expect((await runFlowless(site, { captureJudgeInputs: true })).outcome.judgeInputs).toHaveLength(1);
      } finally {
        await site.close();
      }
    });

    it('has no entry when the page landed on the login page', async () => {
      const site = await startServer({
        routes: {
          '/shop': respond.redirect('/login'),
          '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>'),
        },
      });
      try {
        const { outcome, runDir } = await runFlowless(site, { captureJudgeInputs: true });
        expect(outcome.judgeInputs).toEqual([]);
        expect(existsSync(join(runDir, 'snapshots/shop@1440.yml'))).toBe(false);
        // positive control: the page pass ran and gated on the login redirect
        expect(outcome.findings.map((f) => f.checkId)).toContain('page');
      } finally {
        await site.close();
      }
    });
  });
});
