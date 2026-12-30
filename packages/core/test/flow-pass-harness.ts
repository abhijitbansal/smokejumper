import { parseSpec, type Spec } from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger, type CheckPlugin, type FlowExecutor, type FlowResult, type Judge, type RunPlan } from '../src/index';

/** The server of the flow pass tests: a shop page and a ping endpoint. */
export const startShopServer = (): Promise<TestServer> =>
  startServer({
    routes: {
      '/shop': respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>'),
      '/api/ping': respond.json(200, {}),
    },
  });

export const spec = (flows: string, extra = ''): Spec =>
  parseSpec(`---\nroute: /shop\npurpose: p\n${extra}flows:\n${flows}status: approved\n---\n`, '/r/specs/shop.md', '/r').spec;
export const FLOWS = '  - id: buy\n    steps: [Click buy]\n  - id: pay\n    steps: [Click pay]\n';
export const flowResult = (flowId: string, status: FlowResult['status'], error?: string, steps: FlowResult['steps'] = []): FlowResult => ({
  specId: 'shop', route: '/shop', flowId, viewport: 1440, status, attempts: 1, steps, modelCalls: 0, durationMs: 1, ...(error ? { error } : {}),
});

export const phaseRecorder = (seen: string[]): CheckPlugin => ({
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
export const nonListener: CheckPlugin = {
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

/** Runs `s` in a run plan against the shop server, with the checks and flows given. `ctx` reads the browser and server a test file set up. */
export const createRun = (ctx: () => { browser: Browser; server: TestServer }) =>
  async function run(s: Spec, flows: FlowExecutor, extra: { judge?: Judge; viewports?: number[]; flowViewport?: number; checks?: CheckPlugin[] } = {}) {
    const { browser, server } = ctx();
    const runDir = await makeTempDir('sj-fp-');
    const plan: RunPlan = {
      mode: 'run', baseURL: server.url, targets: [{ spec: s, url: '/shop', viewports: extra.viewports ?? [375, 1440], flowViewport: extra.flowViewport ?? null }],
      specs: [s], excludes: [], concurrency: 2, devServer: false, runDir, deadline: Date.now() + 60_000,
    };
    const outcome = await executeRun(plan, { checks: extra.checks ?? [], log: silentLogger, browser, flows, ...(extra.judge ? { judge: extra.judge } : {}) });
    return { outcome, runDir };
  };

/** A shop whose first connection is dropped and whose retry answers; `hits()` counts the requests it saw. */
export async function startDroppedFirstLoadServer(): Promise<{ server: TestServer; hits: () => number }> {
  let hits = 0;
  const html = respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>');
  const server = await startServer({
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
  return { server, hits: () => hits };
}

/** A listener check that turns any failed request it saw into a finding. */
export const countFailedRequests = (): CheckPlugin => ({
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
});

/**
 * /shop answers 200 until a flow asks for /done, then 500 (an order page, say, that fails once the order is placed). The
 * server holds that, not the browser: what a flow leaves in the browser is cleared before the page is loaded again (D648).
 */
export const startServerErrorAfterFlow = (shopHtml: string): Promise<TestServer> => {
  let done = false;
  return startServer({
    routes: {
      '/done': (req, res) => {
        done = true;
        respond.json(200, {})(req, res);
      },
      '/shop': (req, res) => {
        if (done) {
          res.statusCode = 500;
          res.setHeader('content-type', 'text/html');
          return void res.end('<!doctype html><html lang="en"><title>e</title><body><main><h1>Server error</h1></main></body></html>');
        }
        respond.html(shopHtml)(req, res);
      },
    },
  });
};

/** A listener check like failed-requests: a finding for every response of 400 or more, recorded in `failed`. */
export const failedStatusListener = (failed: string[]): CheckPlugin => ({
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
});
