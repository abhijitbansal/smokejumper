import { request } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { redirectIntoLeftOut } from '../src/left-out';
import { firstStoppedHop, PROBE_LIMIT_MS } from '../src/redirect-follow';

/** The probe of a page before it is loaded, with `exclude` set (D412): which excluded page a redirect leads to, never requesting it. */
let site: TestServer;
let elsewhere: TestServer;
const globs = ['/admin/**'];
const HOPS = 8;

const page = respond.text(200, 'x', 'text/html');
const chain = (): Record<string, RouteHandler> =>
  Object.fromEntries(Array.from({ length: HOPS }, (_, i) => [`/h${i}`, respond.redirect(i === HOPS - 1 ? '/admin/end' : `/h${i + 1}`)]));

const headRefused: RouteHandler = (req, res) => {
  if (req.method === 'HEAD') res.writeHead(405);
  else res.writeHead(302, { location: '/admin/got' });
  res.end();
};

/** Hops that each take 300 ms, to a path that is left out: only a limit of its own ends the probe early. */
const SLOW_HOPS = 10;
const chainOfSlowHops = (): Record<string, RouteHandler> =>
  Object.fromEntries(Array.from({ length: SLOW_HOPS }, (_, i) => [`/s${i}`, respond.delay(300, respond.redirect(i === SLOW_HOPS - 1 ? '/admin/slow-end' : `/s${i + 1}`))]));

/** A page that answers 405 to HEAD, and to a GET that asks for one byte at once; a full GET gets its headers and then no end. */
const holdsItsBodyUnlessAskedForOneByte: RouteHandler = (req, res) => {
  if (req.headers.range !== undefined) {
    res.writeHead(206, { 'content-type': 'text/html', 'content-range': 'bytes 0-0/9' });
    res.end('x');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.write('x');
  setTimeout(() => res.end(), 15_000).unref();
};

// `www.localhost` loops back too: the same site on another origin. There, a visitor with no sign-in is sent to /admin
const toWww = (path: string): RouteHandler => (req, res) => respond.redirect(`http://www.localhost:${site.port}${path}`)(req, res);
const adminUnlessSignedIn: RouteHandler = (req, res) => (req.headers['x-bypass'] === undefined ? respond.redirect('/admin/anonymous') : page)(req, res);

beforeAll(async () => {
  const routes: Record<string, RouteHandler> = {};
  site = await startServer({ routes });
  elsewhere = await startServer({
    routes: {
      '/back': respond.redirect(`${site.url}/admin/back`),
      '/admin/login': page,
      '/logout': respond.redirect(`${site.url}/admin/back`),
    },
  });
  Object.assign(routes, chain(), {
    '/out-and-back': respond.redirect(`${elsewhere.url}/back`),
    '/to-provider': respond.redirect(`${elsewhere.url}/admin/login`),
    '/to-https': respond.redirect(`${site.url.replace('http:', 'https:')}/admin/secure`),
    '/head-refused': headRefused,
    '/loop': respond.redirect('/loop'),
    '/broken': respond.status(500),
    '/signs-out': respond.redirect('/logout'),
    '/logout': respond.redirect('/admin/after'),
    '/plain': page,
    '/via-logout': respond.redirect(`${elsewhere.url}/logout`),
    '/to-encoded': respond.redirect('/%61dmin/x'),
    '/to-www': toWww('/landing'),
    '/landing': adminUnlessSignedIn,
    '/straight-to-www-admin': toWww('/admin/www'),
    ...chainOfSlowHops(),
    '/a1': respond.redirect('/a2'),
    'HEAD /a2': respond.status(405),
    'GET /a2': respond.redirect('/admin/got2'),
    'HEAD /stream': respond.status(405),
    'GET /stream': holdsItsBodyUnlessAskedForOneByte,
  });
});
afterAll(async () => {
  await site.close();
  await elsewhere.close();
});
beforeEach(() => {
  site.requests.length = 0;
  elsewhere.requests.length = 0;
});

const probe = (path: string, more: Partial<Parameters<typeof redirectIntoLeftOut>[1]> = {}) => redirectIntoLeftOut(`${site.url}${path}`, { globs, ...more });
const asked = (server: TestServer): string[] => server.requests.map((q) => q.url);

describe('redirectIntoLeftOut', () => {
  it('follows more than five redirects and requests no excluded page', async () => {
    expect(await probe('/h0')).toBe('/admin/end');
    expect(asked(site)).toContain(`/h${HOPS - 1}`);
    expect(asked(site)).not.toContain('/admin/end');
  });

  it('follows a chain through another origin back to the site', async () => {
    expect(await probe('/out-and-back')).toBe('/admin/back');
    expect(asked(elsewhere)).toContain('/back');
    expect(asked(site)).not.toContain('/admin/back');
  });

  it('takes the https address of the site as a page of the site', async () => {
    expect(await probe('/to-https')).toBe('/admin/secure');
  });

  it('does not take the path of another site for a page that was left out', async () => {
    expect(await probe('/to-provider')).toBeUndefined();
    expect(asked(elsewhere)).toContain('/admin/login');
  });

  it('sends the headers, credentials and cookies of the project to its own origin only', async () => {
    const storageState = { cookies: [{ name: 'sid', value: 'cookie-of-the-site', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' as const }], origins: [] };
    const http = { headers: { 'x-bypass': 'header-of-the-site' }, credentials: { username: 'u', password: 'p' } };
    await probe('/out-and-back', { http, storageState });
    const own = site.requests.find((q) => q.url === '/out-and-back');
    expect(own?.headers).toMatchObject({ 'x-bypass': 'header-of-the-site', cookie: 'sid=cookie-of-the-site', authorization: expect.stringContaining('Basic ') });
    expect(asked(elsewhere)).toContain('/back');
    const other = elsewhere.requests[0]?.headers ?? {};
    expect([other['x-bypass'], other.cookie, other.authorization]).toEqual([undefined, undefined, undefined]);
  });

  it('asks with GET when the server refuses HEAD', async () => {
    expect(await probe('/head-refused')).toBe('/admin/got');
    expect(asked(site)).not.toContain('/admin/got');
  });

  it('stops before a logout path with credentials, and names no excluded page behind it', async () => {
    expect(await probe('/signs-out', { http: { headers: { 'x-bypass': 'h' } } })).toBeUndefined();
    expect(asked(site)).not.toContain('/logout');
  });

  it.each(['/loop', '/broken', '/plain'])('says nothing of %s, which shows no excluded page', async (path) => {
    expect(await probe(path)).toBeUndefined();
  });

  it('stops before a logout path of another site, which a signed-in run never asks, and goes on to the excluded page behind it', async () => {
    expect(await probe('/via-logout', { http: { headers: { 'x-bypass': 'h' } } })).toBe('/admin/back');
    expect(asked(elsewhere)).toContain('/logout');
  });

  it('reads a redirect to a page that is written with an escape as the page it names', async () => {
    expect(await probe('/to-encoded')).toBe('/%61dmin/x');
    expect(asked(site)).not.toContain('/%61dmin/x');
  });

  it('starts the GET at the hop where the HEAD failed, and never asks the hops before it again', async () => {
    expect(await probe('/a1')).toBe('/admin/got2');
    expect(site.requests.map((q) => `${q.method} ${q.url}`)).toEqual(['HEAD /a1', 'HEAD /a2', 'GET /a2']);
  });

  it('reads the headers of that GET only: it asks for one byte, so a body that does not end does not hold the probe', async () => {
    const started = Date.now();
    expect(await probe('/stream')).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(4000);
    expect(site.requests.find((q) => q.method === 'GET')?.headers.range).toBe('bytes=0-0');
  });

  // `www.` of the site is asked without the sign-in: what it answers is not what the signed-in browser would get
  const fromLocalhost = (path: string, http?: { headers: Record<string, string> }) =>
    redirectIntoLeftOut(`http://localhost:${site.port}${path}`, { globs, ...(http ? { http } : {}) });

  it('leaves no page out on the word of a hop it asked without the sign-in', async () => {
    expect(await fromLocalhost('/to-www', { headers: { 'x-bypass': 'h' } })).toBeUndefined();
    expect(asked(site)).toContain('/landing'); // positive control: the www. hop was asked
    expect(asked(site)).not.toContain('/admin/anonymous');
  });

  it('still leaves it out for a probe that carries no sign-in, and when the signed-in hop itself points there (controls)', async () => {
    expect(await fromLocalhost('/to-www')).toBe('/admin/anonymous');
    expect(await fromLocalhost('/straight-to-www-admin', { headers: { 'x-bypass': 'h' } })).toBe('/admin/www');
  });

  it('disposes the context that carries the sign-in when the second context cannot be made', async () => {
    const real = request.newContext.bind(request);
    let disposed = 0;
    const spy = vi
      .spyOn(request, 'newContext')
      .mockImplementationOnce(async (options) => {
        const context = await real(options);
        const dispose = context.dispose.bind(context);
        context.dispose = async () => {
          disposed++;
          await dispose();
        };
        return context;
      })
      .mockRejectedValueOnce(new Error('no second context'));
    try {
      await expect(firstStoppedHop(`${site.url}/plain`, { stops: () => false })).rejects.toThrow('no second context');
      expect(disposed).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('has a limit of its own when it is given no deadline: 20 seconds', () => {
    expect(PROBE_LIMIT_MS).toBe(20_000);
  });

  it('ends at that limit, and says nothing of what it did not reach', async () => {
    expect(await probe('/s0', { limitMs: 700 })).toBeUndefined();
    expect(asked(site)).not.toContain(`/s${SLOW_HOPS - 1}`);
  });

  it('asks nothing once the time of the run is used up', async () => {
    expect(await probe('/h0', { deadline: Date.now() - 1 })).toBeUndefined();
    expect(asked(site)).toEqual([]);
  });
});
