import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { failedRequests } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

describe('failed-requests check', () => {
  let env: Env;
  let other: TestServer;
  beforeAll(async () => {
    other = await startServer({ routes: { '/data': respond.json(200, { ok: true }), '/missing.js': respond.status(404), '/missing.css': respond.status(404), '/missing.png': respond.status(404), '/beacon': respond.status(500) } });
    env = await createEnv({
      routes: {
        '/api/boom': respond.json(500, { error: 'boom' }),
        '/api/ok': respond.json(200, { ok: true }),
        '/api/orders': respond.json(401, { error: 'unauthorized' }),
        '/api/slow': respond.delay(3000, respond.json(200, {})),
        '/ok.svg': respond.text(200, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', 'image/svg+xml'),
        '/favicon.ico': respond.status(404),
        '/failed-requests/trigger-cross-origin-script.html': (req, res) =>
          respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><script src="${other.url}/missing.js"></script><link rel="stylesheet" href="${other.url}/missing.css"></head><body><main><h1>Page</h1></main></body></html>`)(req, res),
        '/failed-requests/clean-cross-origin-fetch-image.html': (req, res) =>
          respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><img src="${other.url}/missing.png" alt="x" width="1" height="1"><script>fetch('${other.url}/beacon', { mode: 'no-cors' }).catch(function () {});</script></main></body></html>`)(req, res),
        '/failed-requests/trigger-cors.html': respond.html(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><script>fetch('${other.url}/data').catch(function () {});</script></main></body></html>`,
        ),
      },
    });
  });
  afterAll(async () => {
    await env.close();
    await other.close();
  });

  const run = (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/failed-requests/${path}`, checks: [failedRequests], ...extra });

  it('flags a 404 image as medium and gating', async () => {
    const r = await run('trigger-image-404.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      checkId: 'failed-requests',
      severity: 'medium',
      gating: true,
      target: 'GET /missing-image.png 404',
      request: { method: 'GET', status: 404, resourceType: 'image' },
    });
  });

  it('flags a 500 fetch as high', async () => {
    const r = await run('trigger-fetch-500.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'GET /api/boom 500' });
  });

  it('flags a failed script as high', async () => {
    const r = await run('trigger-script-404.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'GET /missing.js 404' });
  });

  it('flags a CORS block, naming the blocked URL', async () => {
    const r = await run('trigger-cors.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'cors:/data' });
    expect(r.findings[0]!.message).toContain('blocked by CORS policy');
  });

  it('reports a missing favicon as low and non-gating', async () => {
    const r = await run('trigger-favicon-404.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'low', gating: false, target: 'GET /favicon.ico?v=1 404' });
  });

  it.each(['clean-ok', 'clean-aborted', 'clean-third-party', 'clean-prefetch-404'])('raises nothing on %s', async (name) => {
    const r = await run(`${name}.html`);
    expect(summarize(r), name).toEqual([]);
  });

  it('flags a cross-origin script and stylesheet that fail, with the full URL in the target (R2)', async () => {
    const r = await run('trigger-cross-origin-script.html');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.target, f.severity, f.gating]).sort()).toEqual([
      [`GET ${other.url}/missing.css 404`, 'medium', true],
      [`GET ${other.url}/missing.js 404`, 'medium', true],
    ]);
  });

  it('ignores a cross-origin fetch and image that fail (analytics and beacons), while a same-origin 404 still shows (positive control)', async () => {
    const r = await run('clean-cross-origin-fetch-image.html');
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([]);
    expect((await run('trigger-image-404.html')).findings).toHaveLength(1);
  });

  it('keeps an allowed 401 as a suppressed, non-gating finding; without the allow it gates', async () => {
    const plain = await run('trigger-orders-401.html');
    expect(plain.findings[0]).toMatchObject({ gating: true, target: 'GET /api/orders 401' });
    const allowed = await run('trigger-orders-401.html', {
      checksConfig: { 'failed-requests': { allow: [{ pattern: 'GET /api/orders 401', reason: 'guests' }] } },
    });
    expect(allowed.findings).toHaveLength(1);
    expect(allowed.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: 'GET /api/orders 401' } });
    const wrongStatus = await run('trigger-fetch-500.html', {
      checksConfig: { 'failed-requests': { allow: [{ pattern: 'GET /api/boom 401' }] } },
    });
    expect(wrongStatus.findings[0]).toMatchObject({ gating: true });
  });

  describe('when the first document request is dropped and the navigation retry loads the page (D139)', () => {
    const okPage = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>ok</h1></main></body></html>';
    const boomPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>ok</h1><script>fetch('/api/boom').catch(function () {});</script></main></body></html>`;

    const flakyServer = (secondAttemptBody: string) => {
      const state = { attempts: 0 };
      const promise = startServer({
        routes: {
          '/flaky': (req, res) => {
            state.attempts++;
            if (state.attempts === 1) {
              req.socket.destroy();
              return;
            }
            respond.html(secondAttemptBody)(req, res);
          },
          '/api/boom': respond.json(500, { error: 'boom' }),
          '/favicon.ico': respond.status(404),
        },
      });
      return { state, promise };
    };

    it('records no finding for the dropped first attempt', async () => {
      const { state, promise } = flakyServer(okPage);
      const flaky = await promise;
      try {
        const r = await env.run({ path: '/flaky', server: flaky, checks: [failedRequests] });
        expect(state.attempts).toBe(2);
        expect(r.page.status).toBe(200);
        expect(r.findings.filter((f) => f.gating)).toEqual([]);
        expect(summarize(r).map((f) => f.check)).not.toContain('page');
      } finally {
        await flaky.close();
      }
    });

    it('still records a failure the retried page itself triggers (positive control)', async () => {
      const { state, promise } = flakyServer(boomPage);
      const flaky = await promise;
      try {
        const r = await env.run({ path: '/flaky', server: flaky, checks: [failedRequests] });
        expect(state.attempts).toBe(2);
        expect(r.findings.filter((f) => f.gating)).toHaveLength(1);
        expect(r.findings.find((f) => f.gating)).toMatchObject({
          checkId: 'failed-requests',
          target: 'GET /api/boom 500',
        });
      } finally {
        await flaky.close();
      }
    });
  });
});
