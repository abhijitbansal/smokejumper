/**
 * The browser tells of a new window on its own time, which can be after the page that opened it was read (#36). Here that news is
 * held back on purpose, so each visit meets what a loaded computer gave once in a while.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, BrowserContext, Request, Route } from 'playwright';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { visit } from '../src/commands/page-data';
import { page } from './helpers';

/** Longer than a visit takes: it settles for half a second and reads for a few hundredths. */
const HELD_MS = 2_500;
const READ_MS = 20_000;

const opens = (script: string) => respond.html(page('<p>opener</p>', `<script>addEventListener('load', () => { ${script} })</script>`));
const clicks = (href: string): string =>
  `const a = document.createElement('a'); a.href = '${href}'; a.target = '_blank'; document.querySelector('main').append(a); a.click();`;

let site: TestServer;
let browser: Browser;
beforeAll(async () => {
  site = await startServer({
    routes: {
      '/admin/landing': respond.html(page('<h1>Admin</h1>')),
      '/ok': respond.html(page('<p>fine</p>')),
      '/opens': opens('window.open("/admin/landing")'),
      '/clicks': opens(clicks('/admin/landing')),
      '/blank-and-opens': opens('window.open(""); window.open("/admin/landing")'),
      '/opens-ok': opens('window.open("/ok")'),
      '/blank': opens('window.open("")'),
      '/two': opens('window.open("/ok"); window.open("/admin/landing")'),
      '/redirects': opens('window.open("/go")'),
      '/sent-on': opens('const w = window.open(""); w.location = "/go"'),
      // longer than the rest of a visit takes
      '/go': (_q, r) => void setTimeout(() => r.writeHead(302, { location: '/admin/landing' }).end(), HELD_MS),
      '/downloads': opens('window.open("/file")'),
      '/file': (_q, r) => void r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="a.bin"' }).end('x'),
      // both downloads are of one window, so they say nothing of the other
      '/downloads-and-opens': opens('window.open("/file", "one"); setTimeout(() => window.open("/file?again", "one"), 200); window.open("/admin/landing")'),
      '/closes': opens('const w = window.open("/silent"); setTimeout(() => w.close(), 200)'),
      '/silent': () => undefined,
      '/no-address': opens('window.open("javascript:void 0")'),
    },
  });
  browser = await connectBrowser();
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

const isOfNewWindow = (request: Request): boolean => {
  try {
    return request.frame() === null;
  } catch {
    return true; // no frame yet
  }
};

/** The same browser, whose contexts hear `HELD_MS` late of the first request of a new window, when its path is one of `paths`. */
const hearsLate = (real: Browser, paths: string[]): Browser => {
  // not the request that a redirect led to: Playwright tells of it before its answer, and an answer that came first would be a made-up order (D700)
  const isHeld = (request: Request): boolean => request.redirectedFrom() === null && paths.includes(new URL(request.url()).pathname) && isOfNewWindow(request);
  const later = (request: Request, tell: () => unknown): unknown => (isHeld(request) ? new Promise((done) => setTimeout(done, HELD_MS)).then(tell) : tell());
  const late = (context: BrowserContext): BrowserContext =>
    new Proxy(context, {
      get(target, name) {
        if (name === 'on') return (event: string, hear: (what: never) => unknown) => target.on(event as 'request', (what) => void (event === 'request' ? later(what, () => hear(what as never)) : hear(what as never)));
        if (name === 'route') return (glob: string, handle: (route: Route, request: Request) => unknown) => target.route(glob, (route, request) => later(request, () => handle(route, request)));
        const value: unknown = Reflect.get(target, name);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  return { newContext: async (options: Parameters<Browser['newContext']>[0]) => late(await real.newContext(options)) } as unknown as Browser;
};

const visited = (path: string, { readMs = READ_MS, late = ['/admin/landing', '/ok'] } = {}) => visit(hearsLate(browser, late), `${site.url}${path}`, false, undefined, [], ['/admin/**'], undefined, readMs);

describe('a visit that hears late of a window its page opened', () => {
  it.each([
    ['opens a window on an excluded page', '/opens'],
    ['clicks a link that opens one', '/clicks'],
    ['opens a blank window beside it', '/blank-and-opens'],
    ['starts two downloads in another window', '/downloads-and-opens'],
  ])('refuses a page that %s', async (_how, path) => {
    expect(await visited(path)).toEqual({ status: null, error: 'it has a frame or opens a window on the excluded path /admin/landing', opened: true });
    expect(site.requests.filter((request) => request.url === '/admin/landing')).toEqual([]);
  });

  it('refuses a page that opens a window on an allowed page, told of at once, and one on an excluded page', async () => {
    expect(await visited('/two', { late: ['/admin/landing'] })).toMatchObject({ status: null, error: 'it has a frame or opens a window on the excluded path /admin/landing' });
  });

  it.each([
    ['a window', '/redirects'],
    ['a blank window that it then sends on', '/sent-on'],
  ])('refuses a page that opens %s on an address that redirects to an excluded page slowly', async (_how, path) => {
    expect(await visited(path)).toMatchObject({ status: null, error: 'it has a frame or opens a window on the excluded path /admin/landing' });
  });

  it('hands on a page that opens a window on an allowed page', async () => {
    expect(await visited('/opens-ok')).toMatchObject({ pathname: '/opens-ok', ariaSnapshot: expect.stringContaining('opener') });
  });

  it.each([
    ['a blank window', '/blank'],
    ['a window that starts a download', '/downloads'],
    ['a window that it closes before the server answered', '/closes'],
  ])('hands on a page that opens %s, and does not wait for the time of a read', async (_how, path) => {
    const start = performance.now();
    expect(await visited(path)).toMatchObject({ pathname: path, ariaSnapshot: expect.stringContaining('opener') });
    expect(performance.now() - start).toBeLessThan(READ_MS / 2);
  });

  // nothing ever comes of such a window, so this one test takes the whole time of a read
  it('hands on a page whose window never gets an address, once the time of a read is over', async () => {
    const start = performance.now();
    expect(await visited('/no-address', { readMs: 4_000 })).toMatchObject({ pathname: '/no-address', ariaSnapshot: expect.stringContaining('opener') });
    expect(performance.now() - start).toBeGreaterThan(4_000);
  });
});
