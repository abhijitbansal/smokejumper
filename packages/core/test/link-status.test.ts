import { request as pwRequest, type APIRequestContext } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { createLinkStatusCache } from '../src/index';

describe('createLinkStatusCache', () => {
  let server: TestServer;
  let api: APIRequestContext;
  const hits: string[] = [];
  const track =
    (inner: RouteHandler): RouteHandler =>
    (req, res) => {
      hits.push(`${req.method} ${req.url}`);
      return inner(req, res);
    };

  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/ok': track(respond.text(200, 'fine', 'text/html')),
        '/missing': track(respond.status(404)),
        '/boom': track(respond.status(500)),
        'HEAD /nohead': track(respond.status(405)),
        'GET /nohead': track(respond.text(200, 'x', 'text/html')),
        'HEAD /head-lies': track(respond.status(404)),
        'GET /head-lies': track(respond.text(200, 'x', 'text/html')),
        '/redirect': respond.redirect('/ok'),
        '/slow': respond.delay(1500, respond.status(200)),
      },
    });
    api = await pwRequest.newContext();
  });
  afterAll(async () => {
    await api.dispose();
    await server.close();
  });

  it('uses HEAD and reports status and content type', async () => {
    hits.length = 0;
    const r = await createLinkStatusCache(api).check(`${server.url}/ok`);
    expect(r).toMatchObject({ status: 200, method: 'HEAD' });
    expect(r.contentType).toContain('text/html');
    expect(hits).toEqual(['HEAD /ok']);
  });

  it('retries with GET on 405 and when HEAD says 4xx; the GET status wins', async () => {
    const cache = createLinkStatusCache(api);
    expect(await cache.check(`${server.url}/nohead`)).toMatchObject({ status: 200, method: 'GET' });
    expect(await cache.check(`${server.url}/head-lies`)).toMatchObject({ status: 200, method: 'GET' });
  });

  it('reports 404 and 500 after the GET retry', async () => {
    const cache = createLinkStatusCache(api);
    expect(await cache.check(`${server.url}/missing`)).toMatchObject({ status: 404, method: 'GET' });
    expect(await cache.check(`${server.url}/boom`)).toMatchObject({ status: 500, method: 'GET' });
  });

  it('follows redirects', async () => {
    expect(await createLinkStatusCache(api).check(`${server.url}/redirect`)).toMatchObject({ status: 200, finalUrl: `${server.url}/ok` });
  });

  it('shares one in-flight request per URL and caches the result', async () => {
    hits.length = 0;
    const cache = createLinkStatusCache(api);
    const [a, b, c] = await Promise.all(
      [1, 2, 3].map(() => cache.check(`${server.url}/ok`)),
    );
    await cache.check(`${server.url}/ok`);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(hits).toEqual(['HEAD /ok']);
  });

  it('times out into status null with an error', async () => {
    const r = await createLinkStatusCache(api, { timeoutMs: 300 }).check(`${server.url}/slow`);
    expect(r.status).toBeNull();
    expect(r.error).toBeTruthy();
  });

  it('reports a connection error as status null', async () => {
    const dead = await startServer();
    const url = `${dead.url}/x`;
    await dead.close();
    const r = await createLinkStatusCache(api).check(url);
    expect(r.status).toBeNull();
    expect(r.error).toBeTruthy();
  });
});
