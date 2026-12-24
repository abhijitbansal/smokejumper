import { request as pwRequest, type APIRequestContext } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

  describe('redirects are followed by hand and never leave the origin', () => {
    it('does not fetch the target of a same-origin link that redirects to another origin', async () => {
      const elsewhere = await startServer({ routes: { '/landed': respond.text(200, 'x', 'text/html') } });
      const origin = await startServer({ routes: { '/out': respond.redirect(`${elsewhere.url}/landed`) } });
      try {
        const r = await createLinkStatusCache(api).check(`${origin.url}/out`);
        expect(elsewhere.requests).toEqual([]);
        expect(r).toMatchObject({ status: 302, finalUrl: `${elsewhere.url}/landed`, leftOrigin: true });
      } finally {
        await origin.close();
        await elsewhere.close();
      }
    });

    it('follows same-origin hops and stops at the first off-origin Location', async () => {
      const elsewhere = await startServer({ routes: { '/landed': respond.text(200, 'x', 'text/html') } });
      const origin = await startServer({
        routes: { '/one': respond.redirect('/two'), '/two': respond.redirect(`${elsewhere.url}/landed`) },
      });
      try {
        const r = await createLinkStatusCache(api).check(`${origin.url}/one`);
        expect(origin.requests.map((q) => `${q.method} ${q.url}`)).toEqual(['HEAD /one', 'HEAD /two']);
        expect(elsewhere.requests).toEqual([]);
        expect(r).toMatchObject({ status: 302, finalUrl: `${elsewhere.url}/landed`, leftOrigin: true });
      } finally {
        await origin.close();
        await elsewhere.close();
      }
    });

    it('resolves a relative Location against the hop that sent it', async () => {
      const origin = await startServer({
        routes: { '/a/start': respond.redirect('next'), '/a/next': respond.redirect('/ok'), '/ok': respond.text(200, 'fine', 'text/html') },
      });
      try {
        const r = await createLinkStatusCache(api).check(`${origin.url}/a/start`);
        expect(r).toMatchObject({ status: 200, finalUrl: `${origin.url}/ok`, method: 'HEAD' });
        expect(r.leftOrigin).toBeUndefined();
      } finally {
        await origin.close();
      }
    });

    it('gives up as an error after 5 hops', async () => {
      const origin = await startServer({ routes: { '/loop': respond.redirect('/loop') } });
      try {
        const r = await createLinkStatusCache(api).check(`${origin.url}/loop`);
        expect(r.status).toBeNull();
        expect(r.error).toContain('redirect');
        // the first request plus 5 followed hops, for HEAD and then for the GET retry: a changed hop limit changes these counts
        expect(origin.requests.map((q) => q.method)).toEqual([...Array<string>(6).fill('HEAD'), ...Array<string>(6).fill('GET')]);
      } finally {
        await origin.close();
      }
    });

    // apart from `finalUrl`, which says where an answer came from
    it('says the last address it reached when a redirect leads to no answer', async () => {
      const origin = await startServer({ routes: { '/go': respond.redirect('/drop'), '/drop': (_req, res) => void res.destroy() } });
      try {
        const r = await createLinkStatusCache(api).check(`${origin.url}/go`);
        expect(r).toMatchObject({ status: null, lastUrl: `${origin.url}/drop` });
        expect(r.finalUrl).toBeUndefined();
        expect(r.error).not.toContain('/drop');
      } finally {
        await origin.close();
      }
    });

    it('reports a redirect with no Location header as the response it is', async () => {
      const origin = await startServer({ routes: { '/bare': respond.status(302) } });
      try {
        const r = await createLinkStatusCache(api).check(`${origin.url}/bare`);
        expect(r).toMatchObject({ status: 302 });
        expect(r.leftOrigin).toBeUndefined();
      } finally {
        await origin.close();
      }
    });
  });

  describe('a skip predicate stops the probe before a destructive URL is requested', () => {
    const skip = (u: URL): boolean => u.pathname === '/logout';
    let guarded: TestServer;
    const hits = (path: string): { HEAD: number; GET: number } => {
      const count = (method: string): number => guarded.requests.filter((q) => q.method === method && q.url === path).length;
      return { HEAD: count('HEAD'), GET: count('GET') };
    };

    beforeEach(async () => {
      guarded = await startServer({
        routes: {
          '/bye': respond.redirect('/logout'),
          '/logout': respond.text(200, 'logged out', 'text/html'),
          '/ok': respond.text(200, 'fine', 'text/html'),
          '/hop': respond.redirect('/ok'),
        },
      });
    });
    afterEach(async () => {
      await guarded.close();
    });

    it('stops before a destructive redirect hop', async () => {
      const status = await createLinkStatusCache(api, { skip }).check(`${guarded.url}/bye`);
      expect(status).toMatchObject({ status: null, skipped: true, finalUrl: `${guarded.url}/logout`, method: 'HEAD' });
      expect(hits('/logout')).toEqual({ HEAD: 0, GET: 0 });
      expect(hits('/bye')).toEqual({ HEAD: 1, GET: 0 }); // no GET retry after a skip
    });

    it('sends nothing to a URL the predicate names', async () => {
      const status = await createLinkStatusCache(api, { skip }).check(`${guarded.url}/logout`);
      expect(status).toMatchObject({ status: null, skipped: true, finalUrl: `${guarded.url}/logout` });
      expect(guarded.requests).toEqual([]);
    });

    it('still follows a redirect the predicate does not name (positive control)', async () => {
      const status = await createLinkStatusCache(api, { skip }).check(`${guarded.url}/hop`);
      expect(status).toMatchObject({ status: 200, finalUrl: `${guarded.url}/ok` });
      expect(status.skipped).toBeUndefined();
      expect(hits('/ok').HEAD).toBe(1);
    });

    it('follows a redirect into /logout when no predicate is given (0.2 behaviour)', async () => {
      const status = await createLinkStatusCache(api).check(`${guarded.url}/bye`);
      expect(status).toMatchObject({ status: 200, finalUrl: `${guarded.url}/logout` });
      expect(hits('/logout').HEAD).toBe(1);
    });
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
    expect(r.error).toMatch(/timed? ?out|timeout.*300/i);
  });

  it('reports a connection error as status null', async () => {
    const dead = await startServer();
    const url = `${dead.url}/x`;
    await dead.close();
    const r = await createLinkStatusCache(api).check(url);
    expect(r.status).toBeNull();
    expect(r.error).toContain('ECONNREFUSED');
  });
});
