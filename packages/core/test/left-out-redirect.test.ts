import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { redirectIntoLeftOut } from '../src/left-out';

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

beforeAll(async () => {
  const routes: Record<string, RouteHandler> = {};
  site = await startServer({ routes });
  elsewhere = await startServer({
    routes: {
      '/back': respond.redirect(`${site.url}/admin/back`),
      '/admin/login': page,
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

  it('asks nothing once the time of the run is used up', async () => {
    expect(await probe('/h0', { deadline: Date.now() - 1 })).toBeUndefined();
    expect(asked(site)).toEqual([]);
  });
});
