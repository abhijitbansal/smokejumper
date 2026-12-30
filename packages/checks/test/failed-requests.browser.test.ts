import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fingerprint } from '@smokejumper/core';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { failedRequests } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

describe('failed-requests check', () => {
  let env: Env;
  let other: TestServer;
  beforeAll(async () => {
    other = await startServer({ routes: { '/data': respond.json(200, { ok: true }), '/missing.js': respond.status(404), '/missing.css': respond.status(404), '/missing.png': respond.status(404), '/pixel.gif': respond.status(403), '/beacon': respond.status(500) } });
    env = await createEnv({
      routes: {
        '/api/boom': respond.json(500, { error: 'boom' }),
        '/api/ok': respond.json(200, { ok: true }),
        '/api/orders': respond.json(401, { error: 'unauthorized' }),
        '/api/me': respond.json(401, { error: 'unauthorized' }),
        '/api/auth/session': respond.json(401, { error: 'unauthorized' }),
        '/failed-requests/clean-signed-out.html': respond.html(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Field notes</h1><p>Sign in to see the notes of your crew.</p><a href="/sign-in">Sign in</a><script>fetch('/api/me');fetch('/api/auth/session');</script></main></body></html>`,
        ),
        // a page whose text is all an error, with nothing to go on with
        '/failed-requests/trigger-signed-out-error.html': respond.html(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Field notes</h1><p>Something went wrong, please try again later.</p><a href="/" style="display:none">Home</a><script>fetch('/api/me');</script></main></body></html>`,
        ),
        // the app takes the answer for a user, and breaks
        '/failed-requests/trigger-signed-out-threw.html': respond.html(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Field notes</h1><p>Sign in to see the notes of your crew.</p><a href="/sign-in">Sign in</a><script>fetch('/api/me').then(function (r) { return r.json(); }).then(function (user) { return user.notes.length; });</script></main></body></html>`,
        ),
        '/failed-requests/trigger-signed-out-blank.html': respond.html(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main></main><script>fetch('/api/me');</script></body></html>`,
        ),
        '/api/slow': respond.delay(3000, respond.json(200, {})),
        '/ok.svg': respond.text(200, '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', 'image/svg+xml'),
        '/favicon.ico': respond.status(404),
        '/failed-requests/trigger-cross-origin-script.html': (req, res) =>
          respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><script src="${other.url}/missing.js"></script><link rel="stylesheet" href="${other.url}/missing.css"></head><body><main><h1>Page</h1></main></body></html>`)(req, res),
        '/failed-requests/clean-cross-origin-fetch-image.html': (req, res) =>
          respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><img src="${other.url}/missing.png" alt="x" width="1" height="1"><script>fetch('${other.url}/beacon', { mode: 'no-cors' }).catch(function () {});</script></main></body></html>`)(req, res),
        '/failed-requests/trigger-cross-origin-image.html': (req, res) =>
          respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><img src="${other.url}/missing.png" alt="A product" width="200" height="150"><img src="${other.url}/pixel.gif" alt="" style="display: none"></main></body></html>`)(req, res),
        // images a visitor misses (one with no size at all; one whose words Chromium draws in spite of the size 0, as it does
        // for an inline image with alt text) and images that are sized or parked out of sight
        '/failed-requests/trigger-parked-images.html': (req, res) =>
          respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><style>.none{width:0;height:0}</style></head><body><main><h1>Page</h1><img src="${other.url}/missing.png?bare"><img src="${other.url}/missing.png?shown" alt="A product" width="200" height="150"><img src="${other.url}/missing.png?words" alt="A product" style="width:0;height:0"><img src="${other.url}/missing.png?left" alt="" width="200" height="150" style="position:absolute;left:-9999px"><img src="${other.url}/missing.png?above" alt="" width="200" height="150" style="position:absolute;top:-9999px"><img src="${other.url}/missing.png?flat" style="width:0;height:0"><img src="${other.url}/missing.png?sheet" alt="" class="none"><img src="${other.url}/missing.png?block" alt="x" class="none" style="display:block"><img src="${other.url}/missing.png?capped" alt="x" style="max-width:0"></main></body></html>`)(req, res),
        // failed images that look parked or flat and are not: one that fills its box, one above in a scrolled box, a slide gone
        // by; and an element that takes the place of `document.images`
        '/failed-requests/trigger-moved-images.html': (req, res) =>
          respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><form name="images"></form><div style="width:300px;height:200px"><img src="${other.url}/missing.png?filled" alt="" style="width:0;min-width:100%"></div><div style="width:300px;height:200px"><img src="${other.url}/missing.png?filled-bare" style="width:0;min-width:100%"></div><div style="width:300px;height:200px"><img src="${other.url}/missing.png?filled-block" alt="A product" style="display:block;width:0;min-width:100%"></div><div id="list" style="height:100px;overflow:auto"><img src="${other.url}/missing.png?scrolled" alt="" width="200" height="150" style="display:block"><div style="height:2000px"></div></div><div style="width:300px;overflow:hidden"><div style="display:flex;transform:translateX(-900px)"><img src="${other.url}/missing.png?gone" alt="" width="200" height="150"></div></div><script>document.getElementById('list').scrollTop = 1500</script></main></body></html>`)(req, res),
        // tags that ask for a pixel on pictures that the page sizes itself, as responsive images often are: with alt words,
        // with empty ones and with none, by `srcset`, and by an inline size in px
        '/failed-requests/trigger-responsive-image.html': (req, res) =>
          respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><div style="width:300px"><img src="${other.url}/missing.png?words" alt="A product" width="0" height="0" style="width:100%;height:auto"><img src="${other.url}/missing.png?empty" alt="" width="0" height="0" style="width:100%;height:auto"><img src="${other.url}/missing.png?bare" width="0" height="0" style="width:100%;height:auto"><img srcset="${other.url}/missing.png?set 1x" alt="A product" width="0" height="0"><img src="${other.url}/missing.png?inline" alt="A product" width="1" height="1" style="width:300px;height:200px"></div></main></body></html>`)(req, res),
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

  describe('a script or stylesheet of another site that answers with a server error', () => {
    /** How often each address was asked for. */
    const asked = new Map<string, number>();
    let flaky: TestServer;
    let elsewhere: TestServer;
    let own: Env;
    beforeAll(async () => {
      /** Answers 503 the first `times` times it is asked, and then the file. */
      const busy = (path: string, times: number, type = 'text/javascript'): [string, RouteHandler] => [path, (req, res) => {
        const n = (asked.get(path) ?? 0) + 1;
        asked.set(path, n);
        return (n <= times ? respond.status(503) : respond.text(200, '', type))(req, res);
      }];
      flaky = await startServer({ routes: Object.fromEntries([busy('/once.js', 1), busy('/once.css', 1, 'text/css'), busy('/down.js', 99), busy('/api-once.js', 1), ['/cut.js', (req, res) => {
        const n = (asked.get('/cut.js') ?? 0) + 1;
        asked.set('/cut.js', n);
        if (n > 1) req.socket.destroy();
        else respond.status(503)(req, res);
      }], ['/moved.js', (req, res) => {
        const n = (asked.get('/moved.js') ?? 0) + 1;
        asked.set('/moved.js', n);
        if (n === 1) respond.status(503)(req, res);
        else res.writeHead(302, { location: `${elsewhere.url}/admin/delete?id=1` }).end();
      }], ['/latest.js', (req, res) => {
        const n = (asked.get('/latest.js') ?? 0) + 1;
        asked.set('/latest.js', n);
        if (n === 1) respond.status(503)(req, res);
        else res.writeHead(302, { location: '/v2.js' }).end();
      }], ['/v2.js', respond.text(200, '', 'text/javascript')]]) });
      elsewhere = await startServer({ routes: { '/admin/delete': (req, res) => {
        asked.set('/admin/delete', 1);
        respond.text(200, 'gone')(req, res);
      } } });
      const page = (name: string, tag: string): [string, RouteHandler] => [`/failed-requests/${name}.html`, respond.html(`<!doctype html><html lang="en"><head><title>t</title>${tag}</head><body><h1>Page</h1></body></html>`)];
      const script = (path: string): string => `<script src="${flaky.url}${path}"></script>`;
      own = await createEnv({
        routes: Object.fromEntries([
          page('clean-busy-once', `${script('/once.js')}<link rel="stylesheet" href="${flaky.url}/once.css">`),
          page('trigger-down', script('/down.js')),
          page('trigger-api-origin', script('/api-once.js')),
          page('trigger-cut', script('/cut.js')),
          page('trigger-moved', script('/moved.js')),
          page('clean-moved-on-site', script('/latest.js')),
        ]),
      });
    });
    afterAll(() => Promise.all([own.close(), flaky.close(), elsewhere.close()]));
    const gates = async (name: string, extra: Partial<Parameters<Env['run']>[0]> = {}) => {
      const r = await own.run({ path: `/failed-requests/${name}.html`, checks: [failedRequests], ...extra });
      return [r.warnings, r.findings.map((f) => [f.target.replace(/^GET [^/]+/, ''), f.gating, f.message.includes('(not gating: the other site gave the file when it was asked again)')]).sort()];
    };

    it('is advice when the file comes at the second request', async () => {
      expect(await gates('clean-busy-once')).toEqual([[], [['/once.css 503', false, true], ['/once.js 503', false, true]]]);
    });

    it('fails the run when the file does not come at the second request either', async () => {
      expect(await gates('trigger-down')).toEqual([[], [['/down.js 503', true, false]]]);
      expect(asked.get('/down.js')).toBe(2);
    });

    it('fails the run when the host is one the config names as its own', async () => {
      expect(await gates('trigger-api-origin', { apiOrigins: [flaky.url] })).toEqual([[], [['/api-once.js 503', true, false]]]);
      expect(asked.get('/api-once.js')).toBe(1);
    });

    it('is advice when the second request is sent on to a file of the same host', async () => {
      expect(await gates('clean-moved-on-site')).toEqual([[], [['/latest.js 503', false, true]]]);
    });

    it('fails the run, and follows nothing, when the second request is sent elsewhere', async () => {
      expect(await gates('trigger-moved')).toEqual([[], [['/moved.js 503', true, false]]]);
      expect([asked.get('/moved.js'), asked.get('/admin/delete')]).toEqual([2, undefined]);
    });

    it('fails the run when the second request gets no answer', async () => {
      expect(await gates('trigger-cut')).toEqual([[], [['/cut.js 503', true, false]]]);
      expect(asked.get('/cut.js')).toBe(2);
    });
  });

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

  it('flags a cross-origin script and stylesheet that fail, with the host and path in the target (R2, D211)', async () => {
    const r = await run('trigger-cross-origin-script.html');
    expect(r.warnings).toEqual([]);
    // the host without the scheme: the fingerprint drops a `scheme://host`, so a bare host keeps it apart from the page's own path (D211)
    expect(r.findings.map((f) => [f.target, f.severity, f.gating]).sort()).toEqual([
      [`GET ${new URL(other.url).host}/missing.css 404`, 'medium', true],
      [`GET ${new URL(other.url).host}/missing.js 404`, 'medium', true],
    ]);
    expect(r.findings.map((f) => f.request?.url).sort()).toEqual([`${other.url}/missing.css`, `${other.url}/missing.js`]);
  });

  it('leaves out a failed image that CSS sizes to 0 or that lies outside the document, not one the screen still shows a gap for', async () => {
    const r = await run('trigger-parked-images.html');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => new URL(f.request!.url).search).sort()).toEqual(['?bare', '?shown', '?words']);
  });

  it('reports a failed image that fills its box or that scrolling can bring into view', async () => {
    const r = await run('trigger-moved-images.html');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => new URL(f.request!.url).search).sort()).toEqual(['?filled', '?filled-bare', '?filled-block', '?gone', '?scrolled']);
  });

  it('reports failed images that the page sizes itself although their tags ask for 0 or 1', async () => {
    const r = await run('trigger-responsive-image.html');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => new URL(f.request!.url).search).sort()).toEqual(['?bare', '?empty', '?inline', '?set', '?words']);
    expect(r.findings.map((f) => f.gating)).toEqual([false, false, false, false, false]);
  });

  it('reports a cross-origin image that the page shows a gap for, not one that is hidden, and does not gate', async () => {
    const r = await run('trigger-cross-origin-image.html');
    expect(r.warnings).toEqual([]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'medium', gating: false, request: { url: `${other.url}/missing.png`, resourceType: 'image' } });
    // the browser may stop such an answer before the page sees its status
    expect(r.findings[0]!.target).toMatch(new RegExp(`^GET ${new URL(other.url).host.replace(/[.]/g, '\\.')}/missing\\.png (404|net::ERR_BLOCKED_BY_ORB)$`));
  });

  it('ignores a cross-origin fetch and a tracking pixel that fail (analytics and beacons), while a same-origin 404 still shows (positive control)', async () => {
    const r = await run('clean-cross-origin-fetch-image.html');
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([]);
    expect((await run('trigger-image-404.html')).findings).toHaveLength(1);
  });

  it('keeps an allowed 401 as a suppressed finding; without the allow an anonymous one is advisory and says why (D455)', async () => {
    const plain = await run('trigger-orders-401.html');
    expect(plain.warnings).toEqual([]);
    expect(plain.findings).toHaveLength(1);
    expect(plain.findings[0]).toMatchObject({ gating: false, target: 'GET /api/orders 401' });
    expect(plain.findings[0]!.message).toBe(
      'GET /api/orders returned 401 (fetch) (not gating: the run has no sign-in, and a server may rightly answer 401 to an anonymous visitor)',
    );
    expect(plain.findings[0]!.suppressedBy).toBeUndefined();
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

  it('says nothing of a 401 that tells a visitor of a page with content that nobody is signed in', async () => {
    expect((await run('clean-signed-out.html')).findings).toEqual([]);
  });

  it.each([
    ['shows nothing', 'trigger-signed-out-blank.html'],
    ['shows only a text and no control or link to go on with', 'trigger-signed-out-error.html'],
    ['breaks with an uncaught error', 'trigger-signed-out-threw.html'],
  ])('reports the same 401 on a page that %s', async (_name, path) => {
    expect((await run(path)).findings.map((f) => [f.target, f.gating])).toEqual([['GET /api/me 401', false]]);
  });

  it('gates the same 401 when the pass has a saved sign-in (D455)', async () => {
    const storageState = join(await makeTempDir('sj-state-'), 'state.json');
    await writeFile(storageState, JSON.stringify({ cookies: [], origins: [] }));
    const r = await run('trigger-orders-401.html', { storageState });
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.target, f.severity, f.gating])).toEqual([['GET /api/orders 401', 'high', true]]);
  });

  it('gates the same 401 when the pass sends a header of http access (D455)', async () => {
    const r = await run('trigger-orders-401.html', { http: { headers: { 'x-bypass': 't' } } });
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.target, f.severity, f.gating])).toEqual([['GET /api/orders 401', 'high', true]]);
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

describe('failed-requests check on a script that another site refuses (D454)', () => {
  let env: Env;
  let other: TestServer;
  beforeAll(async () => {
    other = await startServer({
      routes: {
        '/refused.js': respond.status(403),
        '/slow-down.css': respond.status(429),
        '/dropped.js': (req) => {
          req.socket.destroy();
        },
      },
    });
    const page = (head: string) => respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title>${head}</head><body><main><h1>Page</h1></main></body></html>`);
    env = await createEnv({
      routes: {
        '/refused/trigger-403-429.html': page(`<script src="${other.url}/refused.js"></script><link rel="stylesheet" href="${other.url}/slow-down.css">`),
        '/refused/trigger-dropped.html': page(`<script src="${other.url}/dropped.js"></script>`),
      },
    });
  });
  afterAll(async () => {
    await env.close();
    await other.close();
  });

  const run = (name: string, apiOrigins?: string[]) =>
    env.run({ path: `/refused/${name}.html`, checks: [failedRequests], ...(apiOrigins ? { apiOrigins } : {}) });

  it('reports a script that answers 403 and a stylesheet that answers 429 as advisory, saying why', async () => {
    const r = await run('trigger-403-429');
    expect(r.warnings).toEqual([]);
    const host = new URL(other.url).host;
    expect(r.findings.map((f) => [f.target, f.gating]).sort()).toEqual([
      [`GET ${host}/refused.js 403`, false],
      [`GET ${host}/slow-down.css 429`, false],
    ]);
    for (const f of r.findings) expect(f.message).toContain('(not gating: the other site may refuse automated browsers');
  });

  it('reports a script whose server closes without an answer as advisory', async () => {
    const r = await run('trigger-dropped');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => f.gating)).toEqual([false]);
    // which of the two a destroyed socket gives is the browser's choice, and both are refusals
    expect(r.findings[0]!.target).toMatch(new RegExp(`^GET ${new URL(other.url).host.replace(/[.]/g, '\\.')}/dropped\\.js net::ERR_(EMPTY_RESPONSE|CONNECTION_RESET)$`));
  });

  it('gates the same answers from an origin of apiOrigins', async () => {
    const r = await run('trigger-403-429', [other.url]);
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => f.gating)).toEqual([true, true]);
  });
});

describe('failed-requests check on an API origin named in apiOrigins (D154)', () => {
  const cors = { 'access-control-allow-origin': '*' };
  const doc = (script: string) =>
    respond.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1><script>${script}</script></main></body></html>`,
    );
  let env: Env;
  let api: TestServer;
  let otherApi: TestServer;
  let unlisted: TestServer;
  beforeAll(async () => {
    otherApi = await startServer({ routes: { '/orders': respond.json(500, { error: 'boom' }, cors) } });
    api = await startServer({
      routes: {
        '/orders': respond.json(500, { error: 'boom' }, cors),
        '/ok': respond.json(200, { ok: true }, cors),
        '/xhr-fail': respond.json(503, { error: 'down' }, cors),
        '/drop': (req) => {
          req.socket.destroy();
        },
        '/missing.png': respond.status(404),
      },
    });
    unlisted = await startServer({ routes: { '/orders': respond.json(500, { error: 'boom' }, cors) } });
    env = await createEnv({
      routes: {
        '/orders': respond.json(500, { error: 'boom' }),
        '/api-origin/trigger-own-and-api-500.html': doc(`fetch('/orders').catch(function () {}); fetch('${api.url}/orders').catch(function () {});`),
        '/api-origin/trigger-two-api-hosts-500.html': doc(`fetch('${api.url}/orders').catch(function () {}); fetch('${otherApi.url}/orders').catch(function () {});`),
        '/api-origin/trigger-fetch-500.html': doc(`fetch('${api.url}/orders').catch(function () {});`),
        '/api-origin/trigger-xhr-503.html': doc(`var x = new XMLHttpRequest(); x.open('POST', '${api.url}/xhr-fail'); x.send();`),
        '/api-origin/trigger-fetch-dropped.html': doc(`fetch('${api.url}/drop').catch(function () {});`),
        '/api-origin/clean-fetch-200.html': doc(`fetch('${api.url}/ok').catch(function () {});`),
        '/api-origin/trigger-image-404.html': doc(`var i = new Image(); i.src = '${api.url}/missing.png'; document.body.appendChild(i);`),
        '/api-origin/clean-beacon-404.html': doc(`new Image().src = '${api.url}/missing.png';`),
        '/api-origin/clean-unlisted-host.html': doc(`fetch('${unlisted.url}/orders').catch(function () {});`),
      },
    });
  });
  afterAll(async () => {
    await env.close();
    await api.close();
    await otherApi.close();
    await unlisted.close();
  });

  const run = (name: string, apiOrigins: string[] | undefined) =>
    env.run({ path: `/api-origin/${name}.html`, checks: [failedRequests], ...(apiOrigins ? { apiOrigins } : {}) });

  it('a 500 from an apiOrigins host gates, high, naming the full URL', async () => {
    const r = await run('trigger-fetch-500', [api.url]);
    expect(r.warnings).toEqual([]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      checkId: 'failed-requests',
      severity: 'high',
      gating: true,
      target: `GET ${new URL(api.url).host}/orders 500`,
      request: { method: 'GET', url: `${api.url}/orders`, status: 500, resourceType: 'fetch' },
    });
    expect(r.findings[0]!.message).toBe(`GET ${api.url}/orders returned 500 (fetch) on an API origin`);
  });

  it('the same page raises nothing when apiOrigins is not set (third-party fetches stay ignored)', async () => {
    const r = await run('trigger-fetch-500', undefined);
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([]);
  });

  it('a failed XHR and a dropped connection on an apiOrigins host gate too', async () => {
    const xhr = await run('trigger-xhr-503', [api.url]);
    expect(xhr.findings.map((f) => [f.target, f.severity, f.gating, f.request?.resourceType])).toEqual([[`POST ${new URL(api.url).host}/xhr-fail 503`, 'high', true, 'xhr']]);
    const dropped = await run('trigger-fetch-dropped', [api.url]);
    expect(dropped.findings).toHaveLength(1);
    expect(dropped.findings[0]).toMatchObject({ severity: 'high', gating: true, request: { method: 'GET', url: `${api.url}/drop`, resourceType: 'fetch' } });
    expect(dropped.findings[0]!.target).toMatch(new RegExp(`^GET ${new URL(api.url).host.replace(/[.]/g, '\\.')}/drop net::ERR_`));
  });

  // D211: the fingerprint drops a leading `scheme://host`, so a target that carried the full URL of an API origin
  // collided with the page's own path and one baseline entry silenced both
  it('an API origin and the page itself failing on the same path are two findings with two fingerprints', async () => {
    const r = await run('trigger-own-and-api-500', [api.url]);
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => f.target).sort()).toEqual(['GET /orders 500', `GET ${new URL(api.url).host}/orders 500`]);
    const prints = r.findings.map((f) => fingerprint('failed-requests', f.route, f.target));
    expect(new Set(prints).size).toBe(2);
    // the messages and request.url keep the full URL
    expect(r.findings.map((f) => f.request?.url).sort()).toEqual([`${api.url}/orders`, `${env.server.url}/orders`].sort());
  });

  it('two API hosts failing on the same path are two findings with two fingerprints (positive control)', async () => {
    const r = await run('trigger-two-api-hosts-500', [api.url, otherApi.url]);
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => f.target).sort()).toEqual([`GET ${new URL(api.url).host}/orders 500`, `GET ${new URL(otherApi.url).host}/orders 500`].sort());
    expect(new Set(r.findings.map((f) => fingerprint('failed-requests', f.route, f.target))).size).toBe(2);
  });

  it.each([
    ['a fetch that succeeds', 'clean-fetch-200'],
    ['a failing image that is never put on the page (a beacon)', 'clean-beacon-404'],
  ])('raises nothing for %s on an apiOrigins host', async (_name, page) => {
    const r = await run(page, [api.url]);
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([]);
    expect((await run('trigger-fetch-500', [api.url])).findings).toHaveLength(1); // positive control: the origin is watched
  });

  // D504 amends D124: the picture of an app's own second host is missed like one of the page's own origin
  it('a failing image that leaves a gap gates on an apiOrigins host, and is advisory on any other', async () => {
    const listed = await run('trigger-image-404', [api.url]);
    expect(listed.warnings).toEqual([]);
    expect(listed.findings).toHaveLength(1);
    expect(listed.findings[0]).toMatchObject({ severity: 'medium', gating: true, request: { url: `${api.url}/missing.png`, resourceType: 'image' } });
    const unlisted = await run('trigger-image-404', undefined);
    expect(unlisted.findings).toHaveLength(1);
    expect(unlisted.findings[0]).toMatchObject({ severity: 'medium', gating: false, request: { url: `${api.url}/missing.png`, resourceType: 'image' } });
  });

  it('raises nothing for a 500 from a host that apiOrigins does not list', async () => {
    const r = await run('clean-unlisted-host', [api.url]);
    expect(r.warnings).toEqual([]);
    expect(summarize(r)).toEqual([]);
  });

  it('keeps an allowed API failure as a suppressed, non-gating finding (an allow pattern is a path, so it matches on any origin)', async () => {
    const r = await env.run({
      path: '/api-origin/trigger-fetch-500.html',
      checks: [failedRequests],
      apiOrigins: [api.url],
      checksConfig: { 'failed-requests': { allow: [{ pattern: 'GET /orders 500', reason: 'known' }] } },
    });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: 'GET /orders 500' } });
  });
});
