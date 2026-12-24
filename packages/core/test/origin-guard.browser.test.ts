import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { guardOrigin } from '../src/index';

const page = (body: string): string => `<!doctype html><html lang="en"><title>t</title><body>${body}</body></html>`;

describe('guardOrigin', () => {
  let browser: Browser;
  let own: TestServer;
  let foreign: TestServer;
  let framed: TestServer;
  const open: BrowserContext[] = [];

  beforeAll(async () => {
    browser = await connectBrowser();
    foreign = await startServer({
      routes: {
        '/landing': respond.html(page('<h1>Foreign</h1>')),
        '/img.png': respond.status(200, 'x'),
        '/api': respond.json(200, { ok: true }, { 'access-control-allow-origin': '*' }),
      },
    });
    framed = await startServer({ routes: { '/inner': respond.html(page('<h1>Framed</h1>')) } });
    own = await startServer({
      routes: {
        '/home': respond.html(page('<h1>Home</h1>')),
        '/next': respond.html(page('<h1>Next</h1>')),
        '/go-foreign': (req, res) => respond.redirect(`${foreign.url}/landing`)(req, res),
        '/loads-foreign-assets': (req, res) =>
          respond.html(
            page(`<img src="${foreign.url}/img.png"><script>fetch("${foreign.url}/api", { mode: "no-cors" }).catch(() => {});</script>`),
          )(req, res),
        '/has-iframe': (req, res) => respond.html(page(`<iframe src="${framed.url}/inner"></iframe>`))(req, res),
      },
    });
  });
  afterAll(async () => {
    for (const context of open) await context.close();
    await browser.close();
    await own.close();
    await foreign.close();
    await framed.close();
  });

  /** A fresh context with the loopback-only rule, as every test context here has; the guard comes on top of it. */
  const freshContext = async (): Promise<{ context: BrowserContext; tab: Page }> => {
    const context = await browser.newContext();
    open.push(context);
    await blockNonLoopback(context);
    return { context, tab: await context.newPage() };
  };
  const hits = (server: TestServer, path: string): number => server.requests.filter((q) => q.url.split('?')[0] === path).length;
  const reset = (...servers: TestServer[]): void => {
    for (const s of servers) s.requests.length = 0;
  };

  it('aborts a top-level navigation to another origin before any request, and reports it once', async () => {
    reset(foreign);
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await expect(tab.goto(`${foreign.url}/landing`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    expect(hits(foreign, '/landing')).toBe(0);
    expect(guard.takeBlocked()).toBe(foreign.url);
    expect(guard.takeBlocked()).toBeNull();
  });

  it('the same navigation loads the foreign page when no guard is installed (positive control)', async () => {
    reset(foreign);
    const { tab } = await freshContext();
    await tab.goto(`${foreign.url}/landing`);
    expect(hits(foreign, '/landing')).toBe(1);
    expect(await tab.textContent('h1')).toBe('Foreign');
  });

  it('lets a same-origin navigation through and reports nothing', async () => {
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await tab.goto(`${own.url}/home`);
    await tab.goto(`${own.url}/next`);
    expect(await tab.textContent('h1')).toBe('Next');
    expect(guard.takeBlocked()).toBeNull();
    expect(guard.foreignOrigin(tab)).toBeNull();
  });

  it('foreignOrigin names the blocked origin once, then reads the page again', async () => {
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await tab.goto(`${own.url}/home`);
    await expect(tab.goto(`${foreign.url}/landing`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    expect(guard.foreignOrigin(tab)).toBe(foreign.url);
    expect(guard.foreignOrigin(tab)).toBeNull(); // the mark is cleared and the page itself is still on the app
  });

  it('does not block an image or a fetch to another origin (only top-level navigations)', async () => {
    reset(foreign);
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await tab.goto(`${own.url}/loads-foreign-assets`);
    await vi.waitFor(
      () => {
        expect(hits(foreign, '/img.png')).toBe(1);
        expect(hits(foreign, '/api')).toBe(1);
      },
      { timeout: 10_000 },
    );
    expect(guard.takeBlocked()).toBeNull();
  });

  it('does not block a foreign iframe (only the main frame is guarded)', async () => {
    reset(framed);
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await tab.goto(`${own.url}/has-iframe`);
    await vi.waitFor(() => expect(hits(framed, '/inner')).toBe(1), { timeout: 10_000 });
    expect(guard.takeBlocked()).toBeNull();
    expect(guard.foreignOrigin(tab)).toBeNull(); // the page itself never left the app
  });

  it.each([
    ['about:blank', 'about:blank'],
    ['a data: page', 'data:text/html,<h1>inline</h1>'],
  ])('does not abort %s and does not call it a foreign origin', async (_name, url) => {
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await tab.goto(url);
    expect(tab.url().startsWith(url.slice(0, 5))).toBe(true);
    if (url.startsWith('data:')) expect(await tab.textContent('h1')).toBe('inline');
    expect(guard.takeBlocked()).toBeNull();
    expect(guard.foreignOrigin(tab)).toBeNull();
  });

  it('installs one guard and one route per context and origin, however often it is asked', async () => {
    const { context } = await freshContext();
    const route = vi.spyOn(context, 'route');
    const first = await guardOrigin(context, own.url);
    const second = await guardOrigin(context, own.url);
    expect(second).toBe(first);
    expect(route).toHaveBeenCalledTimes(1);
    expect(first.origin).toBe(own.url);
    const other = await guardOrigin(context, foreign.url);
    expect(other).not.toBe(first);
    expect(other.origin).toBe(foreign.url);
  });

  it('aborts window.open to another origin without reporting it for the main page', async () => {
    reset(foreign);
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await tab.goto(`${own.url}/home`);
    await tab.evaluate((url) => void window.open(url), `${foreign.url}/landing`);
    // The guard's own mark is the signal: Playwright does not always report the first request of a popup as failed, because it can
    // end before the popup has a page. Each look asks for the main page's mark first, so one that was put there would be seen.
    const marksOfTab: Array<string | null> = [];
    await expect
      .poll(() => {
        marksOfTab.push(guard.foreignOrigin(tab), guard.takeBlocked(tab));
        return guard.takeBlocked();
      }, { timeout: 10_000 })
      .toBe(foreign.url);
    // the popup made the request, so the main page's next step must not fail for it
    expect(marksOfTab.filter((mark) => mark !== null)).toEqual([]);
    // the guard marks before it aborts, so a request that was let through may still be on its way: a later one of this machine arrives
    await fetch(`${foreign.url}/later`);
    await tab.waitForTimeout(1000);
    expect(hits(foreign, '/later')).toBe(1);
    expect(hits(foreign, '/landing')).toBe(0); // aborted: the foreign server never saw it
    expect(guard.takeBlocked()).toBeNull();
  });

  it('keeps a second page of the context apart: its blocked navigation is not the first page\'s', async () => {
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await tab.goto(`${own.url}/home`);
    const second = await context.newPage();
    await expect(second.goto(`${foreign.url}/landing`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    expect(guard.foreignOrigin(tab)).toBeNull();
    expect(guard.takeBlocked(tab)).toBeNull();
    expect(guard.takeBlocked(second)).toBe(foreign.url);
    expect(guard.takeBlocked(second)).toBeNull();
  });

  it('takeBlocked() without a page returns the latest blocked origin of any page and clears every mark', async () => {
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    const second = await context.newPage();
    await expect(tab.goto(`${foreign.url}/landing`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    await expect(second.goto(`${framed.url}/inner`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    expect(guard.takeBlocked()).toBe(framed.url);
    expect(guard.takeBlocked()).toBeNull();
    expect(guard.takeBlocked(tab)).toBeNull();
  });

  it('names the foreign origin a redirect lands the page on (a hop is not routed, D151)', async () => {
    reset(foreign);
    const { context, tab } = await freshContext();
    const guard = await guardOrigin(context, own.url);
    await tab.goto(`${own.url}/go-foreign`);
    expect(hits(foreign, '/landing')).toBe(1); // the known limit: the landing page was requested once
    expect(guard.takeBlocked()).toBeNull(); // nothing was aborted
    expect(guard.foreignOrigin(tab)).toBe(foreign.url);
  });
});
