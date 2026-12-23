/**
 * A page whose load is over the fail limit is loaded once more before it may fail a run. Each test has its own loopback server,
 * which answers the page as the test plans it: slowly once, slowly twice, with an error the second time. The delays are real
 * (the load time is the thing under test): 2 s against a fail limit of 1 s, and a load with no delay.
 */
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { viewportFor, type PerfContext } from '@smokejumper/core';
import { DEFAULT_PERF } from '@smokejumper/spec';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { consoleCheck, duplicateRequests, failedRequests, perf } from '../src/index';
import { createEnv, type Env } from './helpers';

const LIMITS = { slowWarnMs: 500, slowFailMs: 1000 };
const SLOW_MS = 2000;

/** How the server answers one request of the page: after this many ms, or with an error. */
type Answer = number | 'error' | 'drop';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const html = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><link rel="icon" href="data:,"></head><body><main><h1>Page</h1></main>${body}</body></html>`;

function sendPage(res: ServerResponse, body: string): void {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html(body));
}

/** A server whose `/page.html` is answered by `plan`, one entry a request (the last one repeats), beside the other routes. */
function site(plan: Answer[], body = '<script>fetch("/api/thing")</script>'): Promise<TestServer> {
  let asked = 0;
  return startServer({
    routes: {
      '/page.html': async (_req, res) => {
        const answer = plan[Math.min(asked++, plan.length - 1)]!;
        if (answer === 'drop') return void res.destroy();
        if (answer === 'error') return void res.writeHead(500, { 'content-type': 'text/html' }).end('<p>no</p>');
        await wait(answer);
        sendPage(res, body);
      },
      '/moved.html': (_req, res) => void res.writeHead(302, { location: '/page.html' }).end(),
      '/api/thing': respond.json(200, { ok: true }),
      '/slow.js': async (_req, res) => {
        await wait(SLOW_MS);
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'max-age=600' }).end('window.ready = true;');
      },
    },
  });
}

const asked = (server: TestServer, path: string) => server.requests.filter((r) => r.url === path).length;

describe('perf: a slow page is measured twice', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv();
  });
  afterAll(() => env.close());

  const context = (extra: Partial<PerfContext> = {}): PerfContext => ({ thresholds: { ...DEFAULT_PERF, ...LIMITS }, widest: false, ...extra });

  async function run(plan: Answer[], opts: { path?: string; body?: string; perf?: Partial<PerfContext>; devServer?: boolean } = {}) {
    const server = await site(plan, opts.body);
    try {
      const r = await env.run({
        server,
        path: opts.path ?? '/page.html',
        checks: [perf, duplicateRequests, consoleCheck, failedRequests],
        timeouts: { networkIdleMs: 8000, settleMs: 100 },
        perf: context(opts.perf),
        ...(opts.devServer === true ? { devServer: true } : {}),
      });
      const found = r.findings.map((f) => [f.checkId, f.target, f.gating]);
      const load = r.findings.find((f) => f.details?.['ruleId'] === 'slow-load');
      return { r, found, load, server };
    } finally {
      await server.close();
    }
  }

  it('reports a page that was slow once as a warning that does not gate, and counts nothing of the second load', async () => {
    const { r, found, load, server } = await run([SLOW_MS, 0]);
    expect(found).toEqual([['perf', 'slow-load warn', false]]);
    expect(load!.severity).toBe('medium');
    expect(load!.message).toMatch(/^Page took 2\.\d s, then 0\.\d s on a second load$/);
    expect(load!.details).toMatchObject({ band: 'warn', threshold: 500 });
    expect(load!.details!['actual']).toBeGreaterThanOrEqual(SLOW_MS);
    expect(load!.details!['secondMs']).toBeLessThanOrEqual(1000);
    expect(r.page.metrics.loadMs).toBe(load!.details!['secondMs']);
    expect(r.warnings).toEqual([]);
    // the second load did run the page again, and the pass heard none of it
    expect([asked(server, '/page.html'), asked(server, '/api/thing')]).toEqual([2, 2]);
    const { readFile } = await import('node:fs/promises');
    const log = JSON.parse(await readFile(`${r.runDir}/${r.page.requestLog}`, 'utf8')) as Array<{ resourceType: string }>;
    expect(log.map((e) => e.resourceType).sort()).toEqual(['document', 'fetch']);
  });

  it('follows a redirect both times, and leaves out the slow request of the page it ended on', async () => {
    const { found, server } = await run([SLOW_MS, 0], { path: '/moved.html' });
    expect(found).toEqual([['perf', 'slow-load warn', false]]);
    expect(asked(server, '/moved.html')).toBe(2);
  });

  it('fails a page that is slow both times, and says both times', async () => {
    const { found, load, server } = await run([SLOW_MS]);
    expect(found).toEqual([['perf', 'slow-load fail', true]]);
    expect(load!.message).toMatch(/^Page took 2\.\d s, then 2\.\d s on a second load \(over 1 s\)$/);
    expect(load!.details!['secondMs']).toBeGreaterThanOrEqual(SLOW_MS);
    expect(asked(server, '/page.html')).toBe(2);
  });

  it.each([
    ['an error page', 'error' as const, 'gave another page'],
    ['no answer at all', 'drop' as const, 'failed'],
  ])('fails a slow page whose second load gives %s', async (_name, second, said) => {
    const { found, load } = await run([SLOW_MS, second]);
    expect(found).toEqual([['perf', 'slow-load fail', true]]);
    expect(load!.message).toMatch(new RegExp(`^Page took 2\\.\\d s to load, and a second load ${said} \\(over 1 s\\)$`));
    expect(load!.details).not.toHaveProperty('secondMs');
  });

  it('keeps the slow request of anything but the page itself', async () => {
    const { found } = await run([0], { body: '<script src="/slow.js"></script>' });
    expect(found).toEqual([
      ['perf', 'slow-load fail', true],
      ['perf', 'slow-request fail GET /slow.js', true],
    ]);
  });

  it.each([
    ['on a dev server', { devServer: true }, false],
    ['when the run is out of time', { perf: { deadline: Date.now() - 1 } }, true],
  ])('loads the page once %s', async (_name, opts, gating) => {
    const { found, load, server } = await run([SLOW_MS], opts);
    expect(found).toEqual([['perf', 'slow-load fail', gating]]);
    expect(load!.message).toMatch(/^Page took 2\.\d s to load \(over 1 s\)$/);
    expect(asked(server, '/page.html')).toBe(1);
  });

  it('loads a page under the fail limit once', async () => {
    const { found, server } = await run([SLOW_MS], { perf: { thresholds: { ...DEFAULT_PERF, slowWarnMs: 500, slowFailMs: 3000 } } });
    expect(found.filter((f) => f[1] === 'slow-load warn')).toHaveLength(1);
    expect(asked(server, '/page.html')).toBe(1);
  });

  it('measures the second load without the cache of the first, so a heavy asset the browser may keep still counts', async () => {
    const server = await site([0], '<script src="/slow.js"></script>');
    // no route on this context, as on a pass with no sign-in: a route would turn the browser's cache off by itself. The shared
    // test browser resolves no host but loopback.
    const browserContext = await env.browser.newContext();
    try {
      const page = await browserContext.newPage();
      const url = `${server.url}/page.html`;
      await page.goto(url);
      const session = perf.create({
        route: '/page.html', url, origin: server.url, viewport: viewportFor(1440), suppressions: [], devServer: false,
        phase: () => 'load', links: { check: async () => ({ status: 200, method: 'GET' as const }) }, excludes: [], isSkippedPath: () => false,
        perf: context(),
      });
      await session.collect(page);
      expect((await session.evaluate()).map((f) => [f.target, f.gating])).toEqual([['slow-load fail', true]]);
      expect(asked(server, '/slow.js')).toBe(2);
    } finally {
      await browserContext.close();
      await server.close();
    }
  });
});
