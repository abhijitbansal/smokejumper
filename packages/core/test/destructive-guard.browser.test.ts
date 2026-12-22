import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runPagePass, type LinkStatusCache, type PagePassInput } from '../src/index';

// The browser guard of a pass that carries credentials (D304): which requests it stops and which it lets through.

const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };
const html = (body: string) =>
  respond.html(`<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>t</h1>${body}</main></body></html>`);

/** The paths a server was asked for, query ignored. */
const paths = (server: TestServer): string[] => server.requests.map((q) => q.url.split('?')[0] as string);

describe('the destructive-path guard of a pass', () => {
  let browser: Browser;
  let stateFile: string;
  let other: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    const dir = await makeTempDir('sj-guard-');
    stateFile = join(dir, 'user.json');
    // one cookie for the host 127.0.0.1: cookies are not scoped by port, so it reaches every loopback server
    const cookie = { name: 'sj_session', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' };
    await writeFile(stateFile, JSON.stringify({ cookies: [cookie], origins: [] }));
    other = await startServer({
      routes: {
        '/pixel.png': respond.text(200, 'x', 'image/png'),
        '/users/sign_out': respond.text(200, 'x', 'image/png'),
        '/api/auth/signout': respond.json(200, { signedOut: true }),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await other.close();
  });

  const pass = async (url: string, over: Partial<PagePassInput> = {}) =>
    runPagePass({
      browser,
      route: new URL(url).pathname,
      url,
      width: 1440,
      devServer: false,
      links,
      excludes: [],
      runDir: await makeTempDir('sj-guard-run-'),
      key: 'p@1440',
      checks: [],
      onContext: blockNonLoopback,
      timeouts: { networkIdleMs: 1500, settleMs: 50 },
      ...over,
    });

  describe('a static file with a destructive name', () => {
    let app: TestServer;
    beforeAll(async () => {
      const file = (type: string, body = 'x') => respond.text(200, body, type);
      app = await startServer({
        routes: {
          '/': html(
            `<link rel="stylesheet" href="/assets/delete-dialog.css"><img src="/logout" alt=""><img src="/logout.php" alt=""><img src="/users/delete.php" alt="">` +
              // an image or a media file is loaded only when its name holds more than the listed word
              `<img src="/img/delete-icon.png" alt=""><img src="/img/unsubscribe_banner.webp" alt=""><img src="/img/logout.png" alt=""><img src="/users/sign_out.png" alt="">` +
              `<img src="/logout.gif" alt=""><img src="/logout/pixel.gif" alt=""><img src="/logout%2Fdot.gif" alt=""><img src="/deleted-items/thumb.png" alt=""><audio src="/sessions/logout.mp3" preload="auto"></audio>` +
              `<script src="/signout"></script><script src="/assets/logout.js"></script><script type="module">await import('/assets/DeleteDialog-B3xK9a.js'); fetch('/assets/delete.js');</script>`,
          ),
          '/assets/DeleteDialog-B3xK9a.js': file('text/javascript', 'export default "dialog";'),
          '/assets/delete-dialog.css': file('text/css', 'h1{color:red}'),
          '/assets/logout.js': file('text/javascript', ''),
          '/img/delete-icon.png': file('image/png'),
          '/img/unsubscribe_banner.webp': file('image/webp'),
          '/assets/delete.js': file('text/javascript'),
        },
      });
    });
    afterAll(() => app.close());

    it('is loaded by what it is, and every other request to such a path is still stopped', async () => {
      const result = await pass(`${app.url}/`, { storageState: stateFile, guardDestructive: true });
      expect([...new Set(paths(app))].sort()).toEqual([
        '/',
        '/assets/DeleteDialog-B3xK9a.js',
        '/assets/delete-dialog.css',
        '/assets/logout.js',
        '/img/delete-icon.png',
        '/img/unsubscribe_banner.webp',
      ]);
      // a folder that only starts with a listed word holds its images back too: the word is not in the file name
      expect(result.page.skippedPaths).toEqual([
        '/assets/delete.js',
        '/deleted-items/thumb.png',
        '/img/logout.png',
        '/logout',
        '/logout%2Fdot.gif',
        '/logout.gif',
        '/logout.php',
        '/logout/pixel.gif',
        '/sessions/logout.mp3',
        '/signout',
        '/users/delete.php',
        '/users/sign_out.png',
      ]);
    });
  });

  describe('the pass own navigation', () => {
    let app: TestServer;
    beforeAll(async () => {
      app = await startServer({ routes: { '/deleted-items': html('<p>Items you removed.</p>') } });
    });
    afterAll(() => app.close());

    it('a pass of a spec route that looks destructive loads it: the spec author chose that page', async () => {
      app.requests.length = 0;
      const result = await pass(`${app.url}/deleted-items`, { storageState: stateFile, guardDestructive: true });
      // asked once by hand first (F4, D352: the probe lets the page the pass was given through), then loaded
      expect(app.requests.map((q) => [q.method, q.url])).toEqual([
        ['HEAD', '/deleted-items'],
        ['GET', '/deleted-items'],
      ]);
      expect(result.page.status).toBe(200);
      expect(result.page.skippedPaths).toBeUndefined();
    });

    it('a pass of a crawl does not: nobody chose a crawled URL, so its own navigation is stopped like any other', async () => {
      app.requests.length = 0;
      const result = await pass(`${app.url}/deleted-items`, { storageState: stateFile, guardDestructive: true, crawl: true });
      expect(paths(app).filter((p) => p === '/deleted-items')).toEqual([]);
      expect(result.page.skippedPaths).toEqual(['/deleted-items']);
    });
  });

  describe('another origin that the saved cookie reaches (cookies ignore the port)', () => {
    let app: TestServer;
    beforeAll(async () => {
      app = await startServer({
        routes: {
          '/embeds': html(`<img src="${other.url}/pixel.png" alt=""><img src="${other.url}/users/sign_out" alt="">`),
          // the same host written as `localhost`: the saved cookie is for 127.0.0.1, so no cookie reaches it
          '/embeds-localhost': html(`<img src="http://localhost:${other.port}/users/sign_out" alt="">`),
        },
      });
    });
    afterAll(() => app.close());
    beforeEach(() => {
      other.requests.length = 0;
    });

    it('is not asked for a logout path, while its other requests go on', async () => {
      const result = await pass(`${app.url}/embeds`, { storageState: stateFile, guardDestructive: true });
      expect(paths(other)).toContain('/pixel.png'); // positive control: the page loaded its images
      expect(paths(other)).not.toContain('/users/sign_out');
      expect(result.page.skippedPaths).toEqual(['/users/sign_out']);
    });

    it('is asked for the same path when no saved cookie reaches it (a headers-only pass sends its header to the page origin only)', async () => {
      const result = await pass(`${app.url}/embeds`, { http: { headers: { 'x-bypass': 't' } }, guardDestructive: true });
      expect(paths(other)).toContain('/users/sign_out');
      expect(result.page.skippedPaths).toBeUndefined();
    });

    it('is asked for the same path on a host that no cookie of the state names', async () => {
      const result = await pass(`${app.url}/embeds-localhost`, { storageState: stateFile, guardDestructive: true });
      expect(paths(other)).toContain('/users/sign_out');
      expect(result.page.skippedPaths).toBeUndefined();
    });
  });

  describe('a script that fetches a destructive path on another origin that the cookie reaches', () => {
    /** Holds the page load until the script has told the app what its fetch did, so the pass cannot end before it. */
    const startApp = async () => {
      let settle: () => void = () => {};
      const settled = new Promise<void>((resolve) => (settle = resolve));
      const app = await startServer({
        routes: {
          '/xfetch': html(
            `<script>
              fetch(${JSON.stringify(other.url)} + '/api/auth/signout', { credentials: 'include' })
                .then(() => 'resolved', () => 'rejected')
                .then((outcome) => fetch('/outcome/' + outcome));
            </script><script src="/hold.js"></script>`,
          ),
          '/hold.js': async (req, res) => {
            await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 15_000))]);
            respond.text(200, '', 'text/javascript')(req, res);
          },
          '/outcome/resolved': (req, res) => (settle(), respond.text(200, 'ok')(req, res)),
          '/outcome/rejected': (req, res) => (settle(), respond.text(200, 'ok')(req, res)),
        },
      });
      return app;
    };

    it('resolves with the empty answer the guard gives, and never reaches the other server', async () => {
      other.requests.length = 0;
      const app = await startApp();
      try {
        const result = await pass(`${app.url}/xfetch`, { storageState: stateFile, guardDestructive: true });
        expect(paths(app)).toContain('/outcome/resolved'); // not 'rejected': a rejected fetch is a defect the tool itself caused
        expect(paths(other)).not.toContain('/api/auth/signout');
        expect(result.page.skippedPaths).toEqual(['/api/auth/signout']);
      } finally {
        await app.close();
      }
    });
  });

  describe('a service worker that passes every fetch of its page on', () => {
    // Besides passing the page's fetches on, the worker asks for the sign-out path once when it activates, as a worker
    // does that pre-caches a list of URLs: the request starts in the worker, not in the page.
    const SERVICE_WORKER = `
      self.addEventListener('install', () => self.skipWaiting());
      self.addEventListener('activate', (event) =>
        event.waitUntil(
          clients.claim().then(() => fetch('/api/auth/signout', { credentials: 'include', headers: { 'x-from-sw': '1' } }).catch(() => undefined)),
        ),
      );
      self.addEventListener('fetch', (event) => {
        if (new URL(event.request.url).origin !== self.location.origin) return;
        event.respondWith(fetch(event.request.url, { credentials: 'include', headers: { 'x-from-sw': '1' } }));
      });`;
    /** The page registers the worker, waits until it controls the page, fetches the sign-out path, then says it is done. */
    const startApp = async () => {
      let done: () => void = () => {};
      const finished = new Promise<void>((resolve) => (done = resolve));
      return startServer({
        routes: {
          '/pwa': html(
            `<script>
              (async () => {
                try {
                  const controlled = new Promise((resolve) => (navigator.serviceWorker.controller ? resolve() : navigator.serviceWorker.addEventListener('controllerchange', resolve)));
                  await navigator.serviceWorker.register('/sw.js');
                  await navigator.serviceWorker.ready;
                  await controlled;
                } catch (e) {}
                await fetch('/api/auth/signout').catch(() => {});
                await fetch('/after');
              })();
            </script><script src="/hold.js"></script>`,
          ),
          '/sw.js': respond.text(200, SERVICE_WORKER, 'text/javascript'),
          '/hold.js': async (req, res) => {
            await Promise.race([finished, new Promise((resolve) => setTimeout(resolve, 15_000))]);
            respond.text(200, '', 'text/javascript')(req, res);
          },
          '/after': (req, res) => (done(), respond.text(200, 'ok')(req, res)),
          '/api/auth/signout': respond.json(200, { signedOut: true }),
        },
      });
    };

    it('an unguarded pass sends both sign-out requests through the worker (positive control: the fixture works)', async () => {
      const app = await startApp();
      try {
        await pass(`${app.url}/pwa`);
        const signout = app.requests.filter((q) => q.url === '/api/auth/signout');
        expect(signout.map((q) => q.headers['x-from-sw'])).toEqual(['1', '1']); // the worker's own, then the page's
        expect(paths(app)).toContain('/after');
      } finally {
        await app.close();
      }
    });

    it('a pass with a saved sign-in never sends the sign-out request, whatever the worker does', async () => {
      const app = await startApp();
      try {
        const result = await pass(`${app.url}/pwa`, { storageState: stateFile, guardDestructive: true });
        // positive control: the page ran its script to the end, and the worker controlled it (it marks what it passes on)
        expect(app.requests.find((q) => q.url === '/after')?.headers['x-from-sw']).toBe('1');
        expect(app.requests.filter((q) => q.url === '/api/auth/signout')).toEqual([]);
        expect(result.page.skippedPaths).toEqual(['/api/auth/signout']);
      } finally {
        await app.close();
      }
    });
  });
});
