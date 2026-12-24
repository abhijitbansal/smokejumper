/**
 * A page with something slow is loaded once more before it is reported. Each test has its own loopback server,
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

/** How the server answers one request of the page: after this many ms, with an error, or with a page that never reads. */
type Answer = number | 'error' | 'drop' | 'stuck';

/** A page whose main thread never answers again once something asks for its performance entries. */
const STUCK = '<script>performance.getEntriesByType = () => { for (;;) {} };</script>';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const html = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><link rel="icon" href="data:,"></head><body><main><h1>Page</h1></main>${body}</body></html>`;

function sendPage(res: ServerResponse, body: string): void {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html(body));
}

/** A server whose `/page.html` is answered by `plan`, one entry a request (the last one repeats), beside the other routes. */
function site(plan: Answer[], body = '<script>fetch("/api/thing")</script>'): Promise<TestServer> {
  let asked = 0;
  let askedOnce = 0;
  let stamp = 0;
  const done = (_req: unknown, res: ServerResponse) => void res.writeHead(204).end();
  const slow = async (_req: unknown, res: ServerResponse) => {
    await wait(SLOW_MS);
    sendPage(res, '');
  };
  return startServer({
    routes: {
      '/count': done,
      '/beacon': done,
      '/opened.html': (_req, res) => sendPage(res, ''),
      // a landing address that differs on every load
      '/stamped.html': (_req, res) => void res.writeHead(302, { location: `/page.html?n=${stamp++}` }).end(),
      // addresses that must not be asked for twice: one the run names, one it lands on
      '/unsubscribe.html': slow,
      '/leave.html': (_req, res) => void res.writeHead(302, { location: '/logout.html' }).end(),
      '/logout.html': slow,
      // slow the first time it is asked for, as a cold server is
      '/once.js': async (_req, res) => {
        await wait(askedOnce++ === 0 ? SLOW_MS : 0);
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'max-age=600' }).end('window.ready = true;');
      },
      '/always':async (_req, res) => {
        await wait(SLOW_MS);
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      },
      '/page.html': async (_req, res) => {
        const answer = plan[Math.min(asked++, plan.length - 1)]!;
        if (answer === 'drop') return void res.destroy();
        if (answer === 'error') return void res.writeHead(500, { 'content-type': 'text/html' }).end('<p>no</p>');
        if (answer === 'stuck') return sendPage(res, STUCK);
        await wait(answer);
        sendPage(res, body);
      },
      '/moved.html': (_req, res) => void res.writeHead(302, { location: '/page.html' }).end(),
      '/api/thing': respond.json(200, { ok: true }),
      // slow every time, and at an address the second load does not ask for
      '/widget.js': async (_req, res) => {
        await wait(SLOW_MS);
        res.writeHead(200, { 'content-type': 'text/javascript' }).end('window.ready = true;');
      },
      '/slow.js': async (_req, res) => {
        await wait(SLOW_MS);
        res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'max-age=600' }).end('window.ready = true;');
      },
      '/slow.svg': async (_req, res) => {
        await wait(SLOW_MS);
        res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=600' }).end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
      },
      // quick, and it adds the slow script before the load ends
      '/boot.js': respond.text(200, 'document.head.appendChild(Object.assign(document.createElement("script"), { src: "/slow.js" }));', 'text/javascript'),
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

  it('reports nothing of a page that was slow once, and counts nothing of the second load', async () => {
    const { r, found, server } = await run([SLOW_MS, 0]);
    expect(found).toEqual([]);
    expect(r.page.metrics.loadMs).toBeLessThanOrEqual(1000);
    expect(r.warnings).toEqual([]);
    // the second load did run the page again, and the pass heard none of it
    expect([asked(server, '/page.html'), asked(server, '/api/thing')]).toEqual([2, 2]);
    const { readFile } = await import('node:fs/promises');
    const log = JSON.parse(await readFile(`${r.runDir}/${r.page.requestLog}`, 'utf8')) as Array<{ resourceType: string }>;
    expect(log.map((e) => e.resourceType).sort()).toEqual(['document', 'fetch']);
  });

  // fail band the first time, warn band the second: limits and delays at least 1 s apart
  it('warns for a page over the fail limit once and over the warn limit the second time, and says both times', async () => {
    const { found, load, r } = await run([4500, 1800], { perf: { thresholds: { ...DEFAULT_PERF, slowWarnMs: 500, slowFailMs: 3000 } } });
    expect(found.filter((f) => f[1] === 'slow-load warn')).toHaveLength(1);
    expect(found.every((f) => f[2] === false)).toBe(true);
    expect(load!.severity).toBe('medium');
    expect(load!.message).toMatch(/^Page took 4\.\d s, then [12]\.\d s on a second load$/);
    expect(load!.details).toMatchObject({ band: 'warn', threshold: 500 });
    expect(load!.details!['actual']).toBeGreaterThanOrEqual(4500);
    expect(r.page.metrics.loadMs).toBe(load!.details!['secondMs']);
  }, 30_000);

  it('follows a redirect both times, and leaves out the slow request of the page it ended on', async () => {
    const { found, server } = await run([SLOW_MS, 0], { path: '/moved.html' });
    expect(found).toEqual([]);
    expect(asked(server, '/moved.html')).toBe(2);
  });

  it('fails a page that is slow both times, and says both times', async () => {
    const { found, load, server } = await run([SLOW_MS]);
    expect(found).toEqual([['perf', 'slow-load fail', true]]);
    expect(load!.message).toMatch(/^Page took 2\.\d s, then 2\.\d s on a second load \(over 1 s\)$/);
    expect(load!.details!['secondMs']).toBeGreaterThanOrEqual(SLOW_MS);
    expect(asked(server, '/page.html')).toBe(2);
  });

  it('compares the origin and the path of the two loads, not a query that changes on every load', async () => {
    const { found, server } = await run([SLOW_MS, 0], { path: '/stamped.html' });
    // a second load that was taken for another page would leave `slow-load fail`
    expect(found).toEqual([]);
    expect(asked(server, '/stamped.html')).toBe(2);
  });

  it.each([
    ['the address it is asked for', '/unsubscribe.html', '/unsubscribe.html'],
    ['the address it lands on', '/leave.html', '/logout.html'],
  ])('loads a page once when %s may change something', async (_name, path, landed) => {
    const { found, load, server } = await run([0], { path });
    expect(found).toEqual([['perf', 'slow-load fail', true]]);
    expect(load!.message).toMatch(/^Page took 2\.\d s to load \(over 1 s\)$/);
    expect([asked(server, path), asked(server, landed)]).toEqual([1, 1]);
  });

  it('sends nothing that writes on the second load', async () => {
    const body = '<script>fetch("/count", { method: "POST", body: "x" }); navigator.sendBeacon("/beacon", "x"); fetch("/api/thing", { method: "HEAD" });</script>';
    const { found, server } = await run([SLOW_MS, 0], { body });
    expect(found).toEqual([]);
    // the page ran twice and its HEAD went out twice: what writes went out once
    expect(['/page.html', '/api/thing', '/count', '/beacon'].map((path) => asked(server, path))).toEqual([2, 2, 1, 1]);
  });

  it('asks nothing a second time that acts by its query or by its path, a script and a socket among them', async () => {
    const body =
      '<script>fetch("/count?action=delete"); new WebSocket(location.origin.replace("http", "ws") + "/socket");</script><script src="/count?remove_item=1"></script><script src="/logout?callback=done"></script>';
    const { found, server } = await run([SLOW_MS, 0], { body });
    expect(found.filter((f) => String(f[1]).startsWith('slow-'))).toEqual([]);
    // the page ran twice; each of the others went out once
    expect(['/page.html', '/count?action=delete', '/count?remove_item=1', '/logout?callback=done', '/socket'].map((path) => asked(server, path))).toEqual([2, 1, 1, 1, 1]);
  });

  it('still fails a page that a request holds up which the second load does not send', async () => {
    const { found, load } = await run([0], { body: '<script src="/widget.js?action=remove"></script>' });
    expect(found).toContainEqual(['perf', 'slow-load fail', true]);
    expect(load!.message).toMatch(/^Page took 2\.\d s to load, and a second load could not be compared \(over 1 s\)$/);
  });

  it('still fails a page whose slow script is added by one that the second load does not send', async () => {
    const { found, load, server } = await run([0], { body: '<script src="/boot.js?action=remove"></script>' });
    // the added script's address has no cache headers, which is another rule's matter
    expect(found.filter((f) => String(f[1]).startsWith('slow-'))).toEqual([
      ['perf', 'slow-load fail', true],
      ['perf', 'slow-request fail GET /slow.js', true],
    ]);
    expect(load!.message).toMatch(/^Page took 2\.\d s to load, and a second load could not be compared \(over 1 s\)$/);
    // the refused script went out once, so the second load never came to ask for the slow one
    expect([asked(server, '/boot.js?action=remove'), asked(server, '/slow.js')]).toEqual([1, 1]);
  });

  it('loads a page once when its address acts by its query', async () => {
    const { found, server } = await run([SLOW_MS, 0], { path: '/page.html?action=delete' });
    expect(found).toEqual([['perf', 'slow-load fail', true]]);
    expect(asked(server, '/page.html?action=delete')).toBe(1);
  });

  it('opens no window from the second load', async () => {
    const { server } = await run([SLOW_MS, 0], { body: '<script>window.open("/opened.html")</script>' });
    expect([asked(server, '/page.html'), asked(server, '/opened.html')]).toEqual([2, 1]);
  });

  it('gives up a second load that stops answering after it has loaded', async () => {
    const { found, load } = await run([SLOW_MS, 'stuck']);
    expect(found).toEqual([['perf', 'slow-load fail', true]]);
    expect(load!.message).toMatch(/^Page took 2\.\d s to load, and a second load failed \(over 1 s\)$/);
  }, 30_000);

  it.each([
    ['an error page', 'error' as const, 'gave another page'],
    ['no answer at all', 'drop' as const, 'failed'],
  ])('fails a slow page whose second load gives %s', async (_name, second, said) => {
    const { found, load } = await run([SLOW_MS, second]);
    expect(found).toEqual([['perf', 'slow-load fail', true]]);
    expect(load!.message).toMatch(new RegExp(`^Page took 2\\.\\d s to load, and a second load ${said} \\(over 1 s\\)$`));
    expect(load!.details).not.toHaveProperty('secondMs');
  });

  it('keeps the slow request of anything but the page itself: the load, a script and an image are high findings that gate, with the measured times', async () => {
    const { found, r } = await run([0], { body: '<img src="/slow.svg" alt=""><script src="/slow.js"></script>' });
    expect(found).toEqual([
      ['perf', 'slow-load fail', true],
      ['perf', 'slow-request fail GET /slow.js', true],
      ['perf', 'slow-request fail GET /slow.svg', true],
    ]);
    expect(r.findings.map((f) => f.severity)).toEqual(['high', 'high', 'high']);
    for (const request of r.findings.slice(1)) expect(request.details).toMatchObject({ band: 'fail', threshold: LIMITS.slowFailMs, unit: 'ms' });
    // the server holds the files 2 s; the browser's clock may start a little after it
    for (const f of r.findings) expect(f.details!['actual']).toBeGreaterThanOrEqual(1500);
  });

  // one slow moment: the script held the first load up, and was quick the second time
  it('reports neither a page nor a request that was slow once', async () => {
    const { found, server } = await run([0], { body: '<script src="/once.js"></script>' });
    expect(found).toEqual([]);
    expect(asked(server, '/once.js')).toBe(2);
  });

  it('fails a request made after the load that is slow both times, and drops the one that was slow once', async () => {
    const { found } = await run([0], { body: '<script src="/once.js"></script><script>addEventListener("load", () => setTimeout(() => fetch("/always"), 50))</script>' });
    expect(found).toContainEqual(['perf', 'slow-request fail GET /always', true]);
    expect(found.filter((f) => String(f[1]).includes('/once.js'))).toEqual([]);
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

  it('loads a page once when nothing was slow', async () => {
    const { found, server } = await run([0], { perf: { thresholds: { ...DEFAULT_PERF, slowWarnMs: 1500, slowFailMs: 3000 } } });
    expect(found).toEqual([]);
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
