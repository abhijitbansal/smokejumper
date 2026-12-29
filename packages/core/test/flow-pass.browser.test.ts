import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import type { Browser, BrowserContext } from 'playwright';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { parseSpec } from '@smokejumper/spec';
import { executeRun, runFlowPass, silentLogger, type CheckPlugin, type FlowExecutor, type Judge, type RunPlan } from '../src/index';
import { countFailedRequests, createRun, FLOWS, flowResult, nonListener, phaseRecorder, spec, startDroppedFirstLoadServer, startShopServer } from './flow-pass-harness';

/** The RGB of the top left pixel of a PNG. Every PNG filter leaves the first pixel of the first row as it is. */
function firstPixel(bytes: Buffer): number[] {
  const data: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString('ascii', at + 4, at + 8) === 'IDAT') data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  }
  return [...inflateSync(Buffer.concat(data)).subarray(1, 4)];
}

describe('flow pass', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startShopServer();
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });
  const run = createRun(() => ({ browser, server }));

  it('pictures the page a flow left once its late content is there', async () => {
    const own = await startServer({
      routes: {
        '/shop': respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>'),
        '/done': respond.html(`<!doctype html><html lang="en"><title>d</title><body><script>fetch('/slow').then((r) => r.text()).then(() => { document.documentElement.style.background = '#00ff00'; })</script></body></html>`),
        '/slow': respond.delay(1500, respond.status(200, 'x')),
      },
    });
    try {
      const flows: FlowExecutor = {
        async run(page, input) {
          await page.goto(`${own.url}/done`, { waitUntil: 'commit' });
          return flowResult(input.flow.id, 'passed');
        },
      };
      const { runDir } = await createRun(() => ({ browser, server: own }))(spec('  - id: buy\n    steps: [Click buy]\n'), flows);
      expect(firstPixel(await readFile(join(runDir, 'screenshots/shop@1440-flows.png')))).toEqual([0, 255, 0]);
    } finally {
      await own.close();
    }
  });

  it('records the page a flow ended on, when the app moved there without a load', async () => {
    const flows: FlowExecutor = {
      async run(page, input) {
        await page.evaluate(() => history.pushState({}, '', '/shop/done?order=1'));
        return flowResult(input.flow.id, 'passed');
      },
    };
    const { outcome } = await run(spec('  - id: buy\n    steps: [Click buy]\n'), flows);
    expect(outcome.pages.filter((p) => p.kind === 'flows').map((p) => [p.url, p.endedOn])).toEqual([[`${server.url}/shop`, `${server.url}/shop/done?order=1`]]);
  });

  it('runs each flow once at the widest viewport on a fresh page, in order, and keeps the results', async () => {
    const order: string[] = [];
    const phases: string[] = [];
    const flows: FlowExecutor = {
      async run(page, input) {
        order.push(input.flow.id);
        input.setPhase(`flow:${input.flow.id}:0`);
        phases.push(`${input.flow.id}:${page.viewportSize()?.width}`);
        await page.goto(`${input.baseURL}/shop`); // a flow loads its start page itself: a later one is handed a blank tab (D648)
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
        await page.goto(`${input.baseURL}/shop`);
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
    const { server: flaky, hits } = await startDroppedFirstLoadServer();
    try {
      const flowCalls: string[] = [];
      const flows: FlowExecutor = {
        async run(_page, input) {
          flowCalls.push(input.flow.id);
          return flowResult(input.flow.id, 'passed');
        },
      };
      // A listener check that turns any failed request it saw into a finding: the discarded attempt's must not reach it.
      const failedRequests = countFailedRequests();
      const s = spec(FLOWS);
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: flaky.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-fp-'), deadline: Date.now() + 60_000,
        },
        { checks: [failedRequests], log: silentLogger, browser, flows },
      );
      expect(hits()).toBe(2);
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

  // Playwright sometimes never answers a close that comes right after a navigation; the run then waited for it for ever
  it('a page that never closes after its failed first load does not hold the retry, and the flows run', async () => {
    const { server: flaky, hits } = await startDroppedFirstLoadServer();
    const flows: FlowExecutor = { run: async (_page, input) => flowResult(input.flow.id, 'passed') };
    const firstPageNeverCloses = async (context: BrowserContext): Promise<void> => {
      await blockNonLoopback(context);
      context.once('page', (page) => {
        page.close = () => new Promise<void>(() => undefined);
      });
    };
    try {
      const r = await runFlowPass({
        browser, baseURL: flaky.url, spec: spec(FLOWS), width: 1440, devServer: false, excludes: [], checks: [], flows, runDir: await makeTempDir('sj-fp-'), key: 'stuck@1440.flows',
        links: { check: async () => ({ status: 200, method: 'HEAD' }) }, onContext: firstPageNeverCloses, timeouts: { readMs: 1000 },
      });
      expect(hits()).toBe(2);
      expect(r.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'passed'], ['pay', 'passed']]);
      expect(r.warnings).toEqual(['could not close the page before the navigation retry: no answer', expect.stringContaining('failed once and succeeded on the retry: ')]);
    } finally {
      await flaky.close();
    }
  }, 20_000);

  it('a context that never closes does not hold the pass: it ends with its results', async () => {
    const flows: FlowExecutor = { run: async (_page, input) => flowResult(input.flow.id, 'passed') };
    const contextNeverCloses = async (context: BrowserContext): Promise<void> => {
      await blockNonLoopback(context);
      context.close = () => new Promise<void>(() => undefined);
    };
    const r = await runFlowPass({
      browser, baseURL: server.url, spec: spec(FLOWS), width: 1440, devServer: false, excludes: [], checks: [], flows, runDir: await makeTempDir('sj-fp-'), key: 'context@1440.flows',
      links: { check: async () => ({ status: 200, method: 'HEAD' }) }, onContext: contextNeverCloses, timeouts: { readMs: 1000 },
    });
    expect(r.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'passed'], ['pay', 'passed']]);
  }, 20_000);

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

  it('runs no flow on a page that a script moved to an excluded path, and keeps no flows page or finding for it (D412)', async () => {
    const shop = (body = '') => respond.html(`<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main>${body}</body></html>`);
    const site = await startServer({ routes: { '/old': shop("<script>location.replace('/admin/home')</script>"), '/admin/home': shop(), '/shop': shop() } });
    try {
      const specOf = (name: string) => parseSpec(`---\nroute: /${name}\npurpose: p\nflows:\n${FLOWS}status: approved\n---\n`, `/r/specs/${name}.md`, '/r').spec;
      const ranOn: string[] = [];
      const flows: FlowExecutor = {
        async run(page, input) {
          ranOn.push(new URL(page.url()).pathname);
          return { ...flowResult(input.flow.id, 'passed'), specId: input.spec.id, route: input.spec.frontmatter.route };
        },
      };
      const specs = [specOf('old'), specOf('shop')];
      const targets = specs.map((s) => ({ spec: s, url: s.frontmatter.route, viewports: [1440], flowViewport: null }));
      const plan: RunPlan = { mode: 'run', baseURL: site.url, targets, specs, excludes: [], leftOut: ['/admin/**'], concurrency: 2, devServer: false, runDir: await makeTempDir('sj-fp-left-'), deadline: Date.now() + 60_000 };
      const outcome = await executeRun(plan, { checks: [], log: silentLogger, browser, flows });
      expect(ranOn).toEqual(['/shop', 'blank']); // each flow ran; a later one is handed a blank tab and loads its page itself (D648)
      expect(outcome.flows.map((f) => [f.route, f.flowId])).toEqual([['/shop', 'buy'], ['/shop', 'pay']]);
      expect(outcome.pages.map((p) => [p.route, p.kind])).toEqual([['/shop', 'flows'], ['/shop', 'page']]);
      expect(outcome.findings).toEqual([]);
      expect(outcome.excludedPaths).toEqual(['/old']);
      expect(outcome.warnings).toEqual([
        '/old@1440 (flows): the page moves to the excluded path /admin/home; its flows did not run',
        '/old@1440: the page moves to the excluded path /admin/home; not checked',
      ]);
    } finally {
      await site.close();
    }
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
});
