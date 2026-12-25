import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fingerprint } from '@smokejumper/core';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { duplicateRequests } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

describe('duplicate-requests check', () => {
  let env: Env;
  let flakyHits = 0;
  beforeAll(async () => {
    env = await createEnv({
      routes: {
        '/api/cart': respond.json(200, { items: [] }),
        '/api/poll': respond.json(200, { ok: true }),
        '/api/products': respond.json(200, []),
        '/api/no-content': (_req, res) => {
          res.writeHead(204);
          res.end();
        },
        '/api/file': (_req, res) => {
          res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="a.txt"' });
          res.end('a');
        },
        '/api/flaky': (req, res) => {
          flakyHits++;
          return flakyHits === 1 ? respond.status(503)(req, res) : respond.json(200, { ok: true })(req, res);
        },
      },
    });
  });
  afterAll(() => env.close());

  const run = (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/duplicate-requests/${path}`, checks: [duplicateRequests], ...extra });

  it('flags the same fetch fired twice at once', async () => {
    const r = await run('trigger-double-fetch.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      checkId: 'duplicate-requests',
      severity: 'medium',
      gating: true,
      target: 'GET /api/cart',
    });
    expect(r.findings[0]!.details).toMatchObject({ count: 2, devServer: false });
  });

  it('does not gate in a dev server', async () => {
    const r = await run('trigger-double-fetch.html', { devServer: true });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ gating: false });
    expect(r.findings[0]!.suppressedBy).toBeUndefined();
    expect(r.findings[0]!.details).toMatchObject({ devServer: true });
  });

  it('keeps an allowed duplicate as a suppressed, non-gating finding', async () => {
    const r = await run('trigger-double-fetch.html', {
      checksConfig: { 'duplicate-requests': { allow: [{ pattern: 'GET /api/cart', reason: 'known' }] } },
    });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: 'GET /api/cart' } });
  });

  // a navigation that leaves the page where it is starts no new document, so the repeat around it is a repeat (D470)
  it.each(['trigger-across-no-content', 'trigger-across-download'])('flags the same fetch on both sides of the navigation of %s', async (name) => {
    const r = await run(`${name}.html`);
    expect(r.findings.map((f) => f.target)).toEqual(['GET /api/cart']);
  });

  // the page is loaded twice and each load asks once: two documents, not one that asked twice (D470)
  it.each(['clean-single-fetch', 'clean-polling', 'clean-prefetch', 'clean-prefetch-header', 'clean-reload'])(
    'raises nothing on %s',
    async (name) => {
      const r = await run(`${name}.html`);
      expect(summarize(r), name).toEqual([]);
    },
  );

  it('raises nothing on a page that polls while the page itself is busy now and then', async () => {
    const r = await run('clean-polling-busy.html');
    expect(summarize(r)).toEqual([]);
  });

  // On a loaded computer this process hears of a request late, and the polls of a page look bunched together: that is this
  // process's clock, not the page's. Seen on GitHub's runners: the poller of clean-polling was a gating finding.
  it('raises nothing on a page that polls while this process is too busy to hear of each request in time', async () => {
    const stall = setInterval(() => {
      const until = performance.now() + 250;
      while (performance.now() < until);
    }, 400);
    try {
      const r = await run('clean-polling.html');
      expect(summarize(r)).toEqual([]);
    } finally {
      clearInterval(stall);
    }
  });

  it('raises nothing for a retry after a 503', async () => {
    flakyHits = 0;
    const r = await run('clean-retry-503.html');
    expect(flakyHits).toBe(2);
    expect(summarize(r)).toEqual([]);
  });
});

describe('duplicate-requests check and redirects (D458)', () => {
  const doc = (script: string) =>
    respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><script>${script}</script></main></body></html>`);
  const redirect = (res: ServerResponse, to: string): void => {
    res.writeHead(302, { location: to, 'cache-control': 'no-store' });
    res.end();
  };
  let env: Env;
  let loopHits = 0;
  let backHits = 0;
  beforeAll(async () => {
    env = await createEnv({
      routes: {
        // four redirects to itself, then an answer: every fifth hit ends a chain
        '/api/loop': (req, res) => {
          loopHits++;
          return loopHits % 5 === 0 ? respond.json(200, { ok: true })(req, res) : redirect(res, '/api/loop');
        },
        // to another address and back again, then an answer
        '/api/there': (req, res) => {
          backHits++;
          return backHits === 1 ? redirect(res, '/api/back') : respond.json(200, { ok: true })(req, res);
        },
        '/api/back': (_req, res) => redirect(res, '/api/there'),
        '/x/trap-redirect-loop.html': doc(`fetch('/api/loop').catch(function () {});`),
        '/x/trap-redirect-back.html': doc(`fetch('/api/there').catch(function () {});`),
        // at once: the two chains draw from one counter and end at its 5th and 10th hit
        '/x/trigger-redirect-twice.html': doc(`fetch('/api/loop').catch(function () {}); fetch('/api/loop').catch(function () {});`),
      },
    });
  });
  afterAll(() => env.close());

  const run = (name: string) => env.run({ path: `/x/${name}.html`, checks: [duplicateRequests] });

  it('raises nothing for one fetch that is redirected to its own address', async () => {
    loopHits = 0;
    const r = await run('trap-redirect-loop');
    expect(loopHits).toBe(5);
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([]);
  });

  it('raises nothing for one fetch that is redirected away and back', async () => {
    backHits = 0;
    const r = await run('trap-redirect-back');
    expect(backHits).toBe(2);
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([]);
  });

  it('still counts two fetches of an address that redirects, as two (positive control)', async () => {
    loopHits = 0;
    const r = await run('trigger-redirect-twice');
    expect(loopHits).toBe(10);
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.target, f.details?.['count']])).toEqual([['GET /api/loop', 2]]);
  });
});

describe('duplicate-requests check across origins (Task 5.2)', () => {
  const cors = { 'access-control-allow-origin': '*' };
  const doc = (script: string) =>
    respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><script>${script}</script></main></body></html>`);
  const twice = (url: string, init = '') => `fetch('${url}'${init}).catch(function () {}); fetch('${url}'${init}).catch(function () {});`;
  let env: Env;
  let thirdParty: TestServer;
  let api: TestServer;
  beforeAll(async () => {
    thirdParty = await startServer({ routes: { '/beacon': respond.json(200, { ok: true }, cors), '/api/cart': respond.json(200, { items: [] }, cors) } });
    api = await startServer({ routes: { '/orders': respond.json(200, { ok: true }, cors), '/api/cart': respond.json(200, { items: [] }, cors) } });
    env = await createEnv({
      routes: {
        '/api/cart': respond.json(200, { items: [] }),
        '/x/trigger-own-and-cross-origin.html': doc(`${twice('/api/cart')} ${twice(`${thirdParty.url}/api/cart`)}`),
        '/x/trigger-two-cross-origins.html': doc(`${twice(`${thirdParty.url}/api/cart`)} ${twice(`${api.url}/api/cart`)}`),
        '/x/trap-third-party-beacon.html': doc(twice(`${thirdParty.url}/beacon`, "")),
        '/x/trap-third-party-same-path.html': doc(twice(`${thirdParty.url}/api/cart`)),
        '/x/trigger-same-origin.html': doc(twice('/api/cart')),
        '/x/trigger-api-origin.html': doc(twice(`${api.url}/orders`)),
      },
    });
  });
  afterAll(async () => {
    await env.close();
    await thirdParty.close();
    await api.close();
  });

  const run = (name: string, extra: Partial<Parameters<Env['run']>[0]> = {}) => env.run({ path: `/x/${name}.html`, checks: [duplicateRequests], ...extra });

  it('a third-party beacon fired twice does not gate, while the beacon really was sent twice', async () => {
    const r = await run('trap-third-party-beacon');
    expect(thirdParty.requests.filter((q) => q.url === '/beacon')).toHaveLength(2);
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([]);
  });

  it('a same-origin double fetch still gates (positive control for the trap above)', async () => {
    const r = await run('trigger-same-origin');
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([{ check: 'duplicate-requests', severity: 'medium', gating: true, target: 'GET /api/cart', selector: undefined, suppressed: false }]);
  });

  it('a third-party host that serves the same path as the app is still ignored', async () => {
    const r = await run('trap-third-party-same-path');
    expect(thirdParty.requests.filter((q) => q.url === '/api/cart')).toHaveLength(2);
    expect(summarize(r)).toEqual([]);
  });

  it('crossOrigin: true counts the third-party beacon again, naming its host in the target', async () => {
    const r = await run('trap-third-party-beacon', { checksConfig: { 'duplicate-requests': { allow: [], crossOrigin: true } } });
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([{ check: 'duplicate-requests', severity: 'medium', gating: true, target: `GET ${new URL(thirdParty.url).host}/beacon`, selector: undefined, suppressed: false }]);
  });

  // D211: the fingerprint drops a leading `scheme://host`, so a cross-origin target that carried the full URL collided
  // with the same path on the page's own origin
  it('a doubled own path and the same path doubled on another origin are two findings with two fingerprints', async () => {
    const r = await run('trigger-own-and-cross-origin', { checksConfig: { 'duplicate-requests': { allow: [], crossOrigin: true } } });
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => f.target).sort()).toEqual(['GET /api/cart', `GET ${new URL(thirdParty.url).host}/api/cart`]);
    expect(new Set(r.findings.map((f) => fingerprint('duplicate-requests', f.route, f.target))).size).toBe(2);
  });

  it('the same path doubled on two other origins is two findings with two fingerprints (positive control)', async () => {
    const r = await run('trigger-two-cross-origins', { checksConfig: { 'duplicate-requests': { allow: [], crossOrigin: true } } });
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => f.target).sort()).toEqual(
      [`GET ${new URL(thirdParty.url).host}/api/cart`, `GET ${new URL(api.url).host}/api/cart`].sort(),
    );
    expect(new Set(r.findings.map((f) => fingerprint('duplicate-requests', f.route, f.target))).size).toBe(2);
  });

  it('a double fetch to an apiOrigins host gates by default; an unlisted host does not', async () => {
    const listed = await run('trigger-api-origin', { apiOrigins: [api.url] });
    expect(listed.warnings).toEqual([]);
    expect(summarize(listed)).toEqual([{ check: 'duplicate-requests', severity: 'medium', gating: true, target: `GET ${new URL(api.url).host}/orders`, selector: undefined, suppressed: false }]);
    const unlisted = await run('trigger-api-origin');
    expect(summarize(unlisted)).toEqual([]);
  });
});
