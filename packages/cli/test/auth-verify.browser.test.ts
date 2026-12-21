// The check of a new sign-in, before it is saved: one visit of baseURL in the bundled Chromium.
import { DEFAULT_LOGIN_PATHS } from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { preflightSignIn } from '../src/auth/preflight';
import { shouldVerify, verifyBeforeSave, verifySignIn } from '../src/auth/verify';

const STATE_OK = {
  cookies: [
    { name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' as const },
  ],
  origins: [],
};
const STATE_NONE = { cookies: [], origins: [] };
const loginPaths = DEFAULT_LOGIN_PATHS;

let browser: Browser;
beforeAll(async () => {
  browser = await connectBrowser();
});
afterAll(async () => {
  await browser.close();
});

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function startApp(): Promise<TestServer> {
  const signedIn: RouteHandler = (req, res) =>
    (req.headers.cookie?.includes('sid=ok') ? respond.html('<h1>app</h1>') : respond.redirect('/login'))(req, res);
  const server: TestServer = await startServer({
    routes: {
      '/app': signedIn,
      '/dashboard': signedIn,
      '/login': respond.html('<h1>sign in</h1>'),
      '/': respond.redirect('/dashboard'),
      '/late': respond.html("<script>location.replace('/login')</script>"),
      // moves only once the page has loaded and a request of its own was answered
      '/after-load': respond.html(
        "<script>addEventListener('load', () => fetch('/ping').then(() => location.replace('/login')))</script>",
      ),
      '/ping': respond.status(200, 'ok'),
      // another origin that loads: the same server by another name
      '/away': (req, res) => respond.redirect(`http://localhost:${server.port}/login`)(req, res),
    },
  });
  servers.push(server);
  return server;
}

const verify = (server: TestServer, path: string, state: typeof STATE_OK | typeof STATE_NONE) =>
  verifySignIn({ browser, baseURL: `${server.url}${path}`, state, loginPaths });

describe('verifySignIn', () => {
  it('a state that gets in is ok, and the page was asked by hand once, then loaded once, both with the cookie', async () => {
    const server = await startApp();

    const outcome = await verify(server, '/app', STATE_OK);

    expect(outcome.kind).toBe('ok');
    const asked = server.requests.filter((r) => r.url === '/app');
    expect(asked.map((r) => [r.method, r.headers.cookie])).toEqual([
      ['HEAD', 'sid=ok'],
      ['GET', 'sid=ok'],
    ]);
  });

  it('a state that is sent to the login page is refused', async () => {
    const server = await startApp();

    expect(await verify(server, '/app', STATE_NONE)).toEqual({ kind: 'refused', why: 'login' });
  });

  it('a canonical redirect to another path is ok (control: the same page without the cookie is refused)', async () => {
    const server = await startApp();

    expect((await verify(server, '/', STATE_OK)).kind).toBe('ok');
    expect(await verify(server, '/', STATE_NONE)).toEqual({ kind: 'refused', why: 'login' });
  });

  it('a script that sends the page to the login page after load is refused', async () => {
    const server = await startApp();

    expect(await verify(server, '/late', STATE_OK)).toEqual({ kind: 'refused', why: 'login' });
  });

  it('a script that sends the page to the login page only after it loaded is refused', async () => {
    const server = await startApp();

    expect(await verify(server, '/after-load', STATE_OK)).toEqual({ kind: 'refused', why: 'login' });
  });

  it('a redirect to another origin is refused as offsite, and the outcome names the origin it landed on', async () => {
    const server = await startApp();

    expect(await verify(server, '/away', STATE_OK)).toEqual({
      kind: 'refused',
      why: 'offsite',
      landed: `http://localhost:${server.port}`,
      via: 'probe', // the probe of the chain saw it: the browser never went there
    });
  });

  it('verifySignIn reports the origin it landed on when the app redirects to another host, and no path or query of it', async () => {
    const idp = await startServer({ routes: { '/authorize': respond.html('<h1>idp</h1>') } });
    servers.push(idp);
    const app = await startServer({
      routes: { '/app': respond.redirect(`${idp.url}/authorize?client_id=abc&state=xyz`) },
    });
    servers.push(app);

    const outcome = await verify(app, '/app', STATE_OK);

    // the chain is asked by hand and stops at the first hop that leaves the origin (F4): the idp is never requested
    expect(app.requests.map((r) => [r.method, r.url])).toEqual([['HEAD', '/app']]); // control: the app was asked
    expect(idp.requests).toEqual([]);
    expect(outcome).toEqual({ kind: 'refused', why: 'offsite', landed: idp.url, via: 'probe' });
  });

  // F4 (D352): the check asks baseURL by hand first, hop by hop, with the person's session; the browser would not hand a redirect
  // hop to the guard, so a chain that leaves the origin and comes back into a logout path would have signed the person out.
  describe('the redirect chain of baseURL is asked by hand before the page loads (F4)', () => {
    const chain = (name: string, last: number, end: string): Record<string, RouteHandler> =>
      Object.fromEntries(Array.from({ length: last }, (_, i) => [`/${name}${i + 1}`, respond.redirect(i + 1 === last ? end : `/${name}${i + 2}`)]));
    const startChains = async (): Promise<{ app: TestServer; idp: TestServer }> => {
      let appUrl = '';
      const idp = await startServer({ routes: { '/authorize': (req, res) => respond.redirect(`${appUrl}/logout`)(req, res) } });
      servers.push(idp);
      const app = await startServer({
        routes: {
          '/sso': respond.redirect(`${idp.url}/authorize`),
          '/bye': respond.redirect('/logout'),
          '/logout': respond.html('<h1>signed out</h1>'),
          '/deleted-items': respond.html('<h1>deleted items</h1>'),
          '/ok': respond.html('<h1>ok</h1>'),
          ...chain('long', 7, '/logout'),
          ...chain('five', 5, '/ok'),
        },
      });
      appUrl = app.url;
      servers.push(app);
      return { app, idp };
    };
    const paths = (server: TestServer): string[] => server.requests.map((r) => r.url);

    it('a baseURL that goes to another origin, which sends the person back to /logout, is refused as offsite and nobody is requested but the app', async () => {
      const { app, idp } = await startChains();

      const outcome = await verify(app, '/sso', STATE_OK);

      expect(outcome).toEqual({ kind: 'refused', why: 'offsite', landed: idp.url, via: 'probe' });
      expect(app.requests.find((r) => r.url === '/sso')?.headers.cookie).toBe('sid=ok'); // control: the app was asked, with the session
      expect(idp.requests).toEqual([]);
      expect(paths(app)).not.toContain('/logout');
    });

    it('a baseURL that redirects to /logout is not confirmed, and /logout is never requested', async () => {
      const { app } = await startChains();

      const outcome = await verify(app, '/bye', STATE_OK);

      expect(outcome).toEqual({ kind: 'unconfirmed', why: 'unsafe-redirect' });
      expect(paths(app)).toContain('/bye');
      expect(paths(app)).not.toContain('/logout');
    });

    it('a chain of seven redirects is not followed to its end: it did not load, and its end is never requested (five redirects are ok)', async () => {
      const { app } = await startChains();

      expect((await verify(app, '/five1', STATE_OK)).kind).toBe('ok');
      expect(await verify(app, '/long1', STATE_OK)).toEqual({ kind: 'unconfirmed', why: 'did-not-load' });
      expect(paths(app)).toContain('/long5');
      expect(paths(app)).not.toContain('/long7');
      expect(paths(app)).not.toContain('/logout');
    });

    it('a baseURL whose own path looks like a logout path is still checked: the person chose that page (control)', async () => {
      const { app } = await startChains();

      expect((await verify(app, '/deleted-items', STATE_OK)).kind).toBe('ok');
      expect(app.requests.filter((r) => r.url === '/deleted-items').map((r) => r.method)).toEqual(['HEAD', 'GET']);
    });
  });

  it('a page that does not load is unconfirmed', async () => {
    const server = await startApp();
    await server.close();

    const outcome = await verifySignIn({
      browser,
      baseURL: `${server.url}/app`,
      state: STATE_OK,
      loginPaths,
      timeouts: { navigationMs: 5000 },
    });

    expect(outcome).toEqual({ kind: 'unconfirmed', why: 'did-not-load' });
  });

  // a second client of the shared browser server, closed in the middle of the visit: no second browser starts
  it('a browser that is closed during the visit is lost, not "did not load" (a page that never answers is the control)', async () => {
    const server = await startServer({ routes: { '/hang': () => {} } });
    servers.push(server);
    const mine = await connectBrowser();

    // the chain is asked by hand first, so the probe is what hangs: its limit ends the wait, and the closed browser says why
    const visit = verifySignIn({ browser: mine, baseURL: `${server.url}/hang`, state: STATE_OK, loginPaths, timeouts: { navigationMs: 1500 } });
    await expect.poll(() => server.requests.some((r) => r.url === '/hang')).toBe(true);
    await mine.close();

    expect(await visit).toStrictEqual({ kind: 'lost' });
  });

  it('a page that never answers, with the browser still there, is "did not load" (control)', async () => {
    const server = await startServer({ routes: { '/hang': () => {} } });
    servers.push(server);

    const outcome = await verifySignIn({
      browser,
      baseURL: `${server.url}/hang`,
      state: STATE_OK,
      loginPaths,
      timeouts: { navigationMs: 1000 },
    });

    expect(outcome).toStrictEqual({ kind: 'unconfirmed', why: 'did-not-load' });
  });

  it('a state that cannot be read back, with the browser gone, is lost; with the browser there it is unreadable', async () => {
    const readBack = (connected: boolean) =>
      ({
        isConnected: () => connected,
        newContext: async () => ({
          // the sign-out guard of the visit
          route: async () => {},
          newPage: async () => ({
            goto: async () => ({ status: () => 200 }),
            url: () => 'http://127.0.0.1:1/app',
            waitForLoadState: async () => {},
          }),
          storageState: async () => {
            throw new Error('boom');
          },
          close: async () => {},
        }),
      }) as unknown as Browser;
    // this row is about the read-back, with a fake browser and no app: the ask by hand of the chain (F4) is not under test
    const visit = (connected: boolean) =>
      verifySignIn({ browser: readBack(connected), baseURL: 'http://127.0.0.1:1/app', state: STATE_OK, loginPaths, refuse: async () => undefined });

    expect(await visit(false)).toStrictEqual({ kind: 'lost' });
    expect(await visit(true)).toStrictEqual({ kind: 'unconfirmed', why: 'unreadable' });
  });

  // Playwright's own error for this state quotes the cookie: only the fixed outcome may leave
  it('a state the browser will not load is unloadable, not merely unconfirmed, and no context is left open', async () => {
    const server = await startApp();
    const before = browser.contexts().length;
    const bad = { cookies: [{ ...STATE_OK.cookies[0]!, domain: '', path: '' }], origins: [] };

    const outcome = await verifySignIn({ browser, baseURL: `${server.url}/app`, state: bad, loginPaths });

    expect(outcome).toStrictEqual({ kind: 'unloadable' });
    expect(server.requests).toEqual([]);
    expect(browser.contexts()).toHaveLength(before);
  });

  it.each(['newContext', 'sendAccessTo', 'newPage'] as const)(
    'a browser that fails at %s makes the state unloadable, and the context it opened is closed',
    async (stage) => {
      let opened = 0;
      let closed = 0;
      const fail = (at: typeof stage) => async () => {
        if (at === stage) throw new Error('boom SJ-MARKER');
      };
      const broken = {
        newContext: async () => {
          await fail('newContext')();
          opened += 1;
          return {
            route: fail('sendAccessTo'),
            newPage: fail('newPage'),
            close: async () => {
              closed += 1;
            },
          };
        },
      } as unknown as Browser;

      const outcome = await verifySignIn({
        browser: broken,
        baseURL: 'http://127.0.0.1:1/app',
        state: STATE_OK,
        loginPaths,
        http: { headers: { 'x-bypass': 'k1' } },
      });

      expect(outcome).toStrictEqual({ kind: 'unloadable' });
      expect(closed).toBe(opened);
    },
  );

  it.each([401, 403])('a page that answers %i is refused: the state does not sign in', async (status) => {
    const server = await startServer({ routes: { '/app': respond.status(status, 'no') } });
    servers.push(server);

    expect(await verify(server, '/app', STATE_OK)).toEqual({ kind: 'refused', why: 'denied' });
  });

  it.each([404, 500])('a page that answers %i confirms nothing: it is not ok and not refused', async (status) => {
    const server = await startServer({ routes: { '/app': respond.status(status, 'no') } });
    servers.push(server);

    expect(await verify(server, '/app', STATE_OK)).toEqual({ kind: 'unconfirmed', why: 'error-status' });
  });

  it('an ok outcome carries the state as it was after the visit, a second origin included', async () => {
    const server = await startServer({
      routes: { '/app': respond.html("<script>localStorage.setItem('tok', 'rotated')</script>") },
    });
    servers.push(server);
    const second = { origin: 'https://second.example.test', localStorage: [{ name: 'k', value: 'v' }] };
    const state = { cookies: [], origins: [{ origin: server.url, localStorage: [{ name: 'tok', value: 'first' }] }, second] };

    const outcome = await verifySignIn({ browser, baseURL: `${server.url}/app`, state, loginPaths });

    expect(outcome.kind).toBe('ok');
    const after = outcome.kind === 'ok' ? outcome.state.origins : [];
    expect(after.find((o) => o.origin === server.url)?.localStorage).toEqual([{ name: 'tok', value: 'rotated' }]);
    expect(after.find((o) => o.origin === second.origin)).toEqual(second);
  });

  it('http.headers reach the app on the check visit', async () => {
    const server = await startApp();

    await verifySignIn({
      browser,
      baseURL: `${server.url}/app`,
      state: STATE_OK,
      loginPaths,
      http: { headers: { 'x-bypass': 'k1' } },
    });

    // the probe by hand first, then the page
    expect(server.requests.filter((r) => r.url === '/app').map((r) => [r.method, r.headers['x-bypass']])).toEqual([
      ['HEAD', 'k1'],
      ['GET', 'k1'],
    ]);
  });

  it('the check leaves no context open', async () => {
    const server = await startApp();
    const before = browser.contexts().length;

    const outcomes = [await verify(server, '/app', STATE_OK), await verify(server, '/app', STATE_NONE)];

    // control: both checks ran to an outcome
    expect(outcomes.map((o) => o.kind)).toEqual(['ok', 'refused']);
    expect(browser.contexts()).toHaveLength(before);
  });
});

describe('verifyBeforeSave', () => {
  it('a base URL that is itself a login page is not visited (control: another page launches the browser once)', async () => {
    const server = await startApp();
    let launches = 0;
    const launch = () => {
      launches += 1;
      return connectBrowser();
    };

    const skipped = await verifyBeforeSave({ launch, baseURL: `${server.url}/login`, state: STATE_OK, loginPaths });

    expect(skipped).toEqual({ kind: 'skipped' });
    expect(launches).toBe(0);
    expect(server.requests).toEqual([]);

    const checked = await verifyBeforeSave({ launch, baseURL: `${server.url}/app`, state: STATE_OK, loginPaths });

    expect(checked.kind).toBe('ok');
    expect(launches).toBe(1);
  });

  it('closes the browser it launched', async () => {
    const server = await startApp();
    let launched: Browser | undefined;
    const launch = async () => (launched = await connectBrowser());

    await verifyBeforeSave({ launch, baseURL: `${server.url}/app`, state: STATE_OK, loginPaths });

    expect(launched?.isConnected()).toBe(false);
  });

  it('a browser that does not start is unconfirmed, and its error is not passed on', async () => {
    const launch = async (): Promise<Browser> => {
      throw new Error('boom SJ-MARKER');
    };

    const outcome = await verifyBeforeSave({ launch, baseURL: 'http://127.0.0.1:1/app', state: STATE_OK, loginPaths });

    expect(outcome).toStrictEqual({ kind: 'unconfirmed', why: 'no-browser' });
  });
});

// The check loads baseURL with the person's own session, and the preflight loads it with the config's access headers: a
// page that fetches a sign-out path on load (a framework prefetch, a script) must not reach the server from either.
describe('a visit of baseURL sends no request to a sign-out path', () => {
  const SIGNOUT = '/api/auth/signout';
  /** a page that asks for a sign-out path and, as a control, for an ordinary path, both as soon as it loads */
  async function startPrefetching(): Promise<TestServer> {
    const server = await startServer({
      routes: {
        '/app': respond.html(`<script>fetch('/ping'); fetch('${SIGNOUT}?_rsc=1'); fetch('${SIGNOUT}', { method: 'POST' })</script>`),
        '/ping': respond.status(200, 'ok'),
        [SIGNOUT]: respond.status(200, 'signed out'),
      },
    });
    servers.push(server);
    return server;
  }
  const paths = (server: TestServer): string[] => server.requests.map((r) => r.url.split('?')[0] as string);

  it('the check after the copy asks the page and its ordinary request with the cookie, and the sign-out path never', async () => {
    const server = await startPrefetching();

    const outcome = await verify(server, '/app', STATE_OK);

    expect(outcome.kind).toBe('ok');
    // positive control: the page ran, and its own request carried the copied session
    expect(server.requests.filter((r) => r.url === '/ping').map((r) => r.headers.cookie)).toEqual(['sid=ok']);
    expect(paths(server)).not.toContain(SIGNOUT);
  });

  it('the preflight asks the page and its ordinary request, and the sign-out path never', async () => {
    const server = await startPrefetching();

    const found = await preflightSignIn({ baseURL: `${server.url}/app`, loginPaths, launch: connectBrowser });

    expect(found).toEqual({ kind: 'open' });
    expect(paths(server)).toContain('/ping');
    expect(paths(server)).not.toContain(SIGNOUT);
  });
});

// F4 (D352): the preflight carries the config's headers or credentials, so it asks baseURL by hand first, as a run does
describe('the preflight with http access asks the redirect chain by hand before the page loads', () => {
  const HEADERS = { headers: { 'x-bypass': 'k1' } };
  async function startAppAndIdp(): Promise<{ app: TestServer; idp: TestServer }> {
    let appUrl = '';
    const idp = await startServer({
      routes: { '/authorize': (req, res) => respond.redirect(`${appUrl}/logout`)(req, res), '/plain': respond.html('<h1>sign in</h1>') },
    });
    servers.push(idp);
    const app = await startServer({
      routes: {
        '/sso': respond.redirect(`${idp.url}/authorize`),
        '/sso-plain': respond.redirect(`${idp.url}/plain`),
        '/bye': respond.redirect('/logout'),
        '/logout': respond.html('<h1>signed out</h1>'),
        '/app': respond.html('<h1>app</h1>'),
      },
    });
    appUrl = app.url;
    servers.push(app);
    return { app, idp };
  }

  it('a baseURL that goes to another origin is elsewhere, and neither that origin nor /logout is requested', async () => {
    const { app, idp } = await startAppAndIdp();

    const found = await preflightSignIn({ baseURL: `${app.url}/sso`, loginPaths, http: HEADERS, launch: connectBrowser });

    expect(found).toEqual({ kind: 'elsewhere', landed: idp.url });
    expect(app.requests.find((r) => r.url === '/sso')?.headers['x-bypass']).toBe('k1'); // control: the app was asked, with the header
    expect(idp.requests).toEqual([]);
    expect(app.requests.map((r) => r.url)).not.toContain('/logout');
  });

  it('a baseURL that redirects to /logout is unreachable, and /logout is never requested', async () => {
    const { app } = await startAppAndIdp();

    const found = await preflightSignIn({ baseURL: `${app.url}/bye`, loginPaths, http: HEADERS, launch: connectBrowser });

    expect(found).toEqual({ kind: 'unreachable' });
    expect(app.requests.map((r) => r.url)).toEqual(['/bye']);
  });

  it('with no header and no credential nothing is asked by hand: the visit is the one of 0.3 (control)', async () => {
    const { app, idp } = await startAppAndIdp();

    const found = await preflightSignIn({ baseURL: `${app.url}/sso-plain`, loginPaths, launch: connectBrowser });

    expect(found).toEqual({ kind: 'elsewhere', landed: idp.url });
    expect(app.requests.some((r) => r.method === 'HEAD')).toBe(false);
    expect(idp.requests.map((r) => r.url)).toEqual(['/plain']); // the browser went there, as it always did
  });

  it('a page behind the header that opens is open: asked by hand, then loaded (control)', async () => {
    const { app } = await startAppAndIdp();

    const found = await preflightSignIn({ baseURL: `${app.url}/app`, loginPaths, http: HEADERS, launch: connectBrowser });

    expect(found).toEqual({ kind: 'open' });
    expect(app.requests.map((r) => [r.method, r.url])).toEqual([['HEAD', '/app'], ['GET', '/app']]);
  });
});

describe('shouldVerify', () => {
  it.each([
    ['/login', false],
    ['/Login/', false],
    ['/en/login', false],
    ['/auth/x', false],
    ['/', true],
    ['/app', true],
    ['/login-help', true],
  ])('shouldVerify reads the login paths in any letter case and without a trailing slash: %s is %j', (path, expected) => {
    expect(shouldVerify(`https://a.test${path}`, DEFAULT_LOGIN_PATHS)).toBe(expected);
  });
});
