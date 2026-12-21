import type { Browser, BrowserContext } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { createSkippedPaths, guardDestructiveRequests, watchStoppedNavigation } from '../src/index';

const SESSION = [{ name: 'sj_session', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' as const }];

describe('watchStoppedNavigation: what a flow step learns of a navigation the guard stopped', () => {
  let browser: Browser;
  let site: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    site = await startServer({
      routes: {
        '/shop': respond.html(
          '<!doctype html><html lang="en"><title>shop</title><body><main><a id="out" href="/users/sign_out/123e4567-e89b-12d3-a456-426614174000">Sign out</a><button id="fetch" onclick="fetch(\'/api/auth/signout\')">Ping</button></main></body></html>',
        ),
        '/users/sign_out/123e4567-e89b-12d3-a456-426614174000': respond.html('<!doctype html><title>login</title><h1>Login</h1>'),
        '/api/auth/signout': respond.json(200, { ok: true }),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await site.close();
  });

  async function context(guarded: boolean): Promise<BrowserContext> {
    const ctx = await browser.newContext();
    await blockNonLoopback(ctx);
    if (guarded) {
      await ctx.addCookies(SESSION);
      await guardDestructiveRequests(ctx, new URL(site.url).origin, createSkippedPaths());
    }
    return ctx;
  }

  it('reports the masked path of a click on a sign-out link, without the request reaching the server', async () => {
    const ctx = await context(true);
    const page = await ctx.newPage();
    await page.goto(`${site.url}/shop`);
    const watch = watchStoppedNavigation(page)!;
    expect(watch.path).toBeNull();
    page.click('#out', { timeout: 3000 }).catch(() => undefined); // never settles on its own: the stopped navigation does not commit
    expect(await watch.stopped).toBe('/users/sign_out/REDACTED');
    expect(watch.path).toBe('/users/sign_out/REDACTED');
    expect(site.requests.filter((q) => q.url.startsWith('/users/sign_out'))).toEqual([]);
    expect(site.requests.map((q) => q.url)).toContain('/shop'); // positive control: the pass ran
    watch.close();
    await ctx.close();
  });

  it('does not report a stopped script request: only a navigation leaves a click waiting', async () => {
    const ctx = await context(true);
    const page = await ctx.newPage();
    await page.goto(`${site.url}/shop`);
    const watch = watchStoppedNavigation(page)!;
    const answered = page.waitForResponse((r) => r.url().endsWith('/api/auth/signout'));
    await page.click('#fetch');
    expect((await answered).status()).toBe(204); // the guard did stop it
    expect(watch.path).toBeNull();
    expect(site.requests.map((q) => q.url)).not.toContain('/api/auth/signout');
    watch.close();
    await ctx.close();
  });

  it('does not report another page of the same context', async () => {
    const ctx = await context(true);
    const [mine, theirs] = [await ctx.newPage(), await ctx.newPage()];
    await mine.goto(`${site.url}/shop`);
    await theirs.goto(`${site.url}/shop`);
    const watch = watchStoppedNavigation(mine)!;
    const answered = theirs.waitForResponse((r) => r.url().includes('/users/sign_out/'));
    theirs.click('#out', { timeout: 3000 }).catch(() => undefined);
    await answered;
    expect(watch.path).toBeNull();
    watch.close();
    await ctx.close();
  });

  // B6: a link with target=_blank opens a page that nobody watches, and the navigation there is the one the guard stops
  it('with anyPage, reports a stopped navigation of another page of the same context', async () => {
    const ctx = await context(true);
    const [mine, theirs] = [await ctx.newPage(), await ctx.newPage()];
    await mine.goto(`${site.url}/shop`);
    await theirs.goto(`${site.url}/shop`);
    const watch = watchStoppedNavigation(mine, { anyPage: true })!;
    const own = watchStoppedNavigation(mine)!;
    const answered = theirs.waitForResponse((r) => r.url().includes('/users/sign_out/'));
    theirs.click('#out', { timeout: 3000 }).catch(() => undefined);
    await answered;
    expect(watch.path).toBe('/users/sign_out/REDACTED');
    expect(own.path).toBeNull(); // positive control: the page's own watch still ignores another page
    watch.close();
    own.close();
    await ctx.close();
  });

  it('is undefined on a context without the guard, and a closed watch hears nothing', async () => {
    const open = await context(false);
    const anonymous = await open.newPage();
    await anonymous.goto(`${site.url}/shop`);
    expect(watchStoppedNavigation(anonymous)).toBeUndefined();
    await open.close();

    const ctx = await context(true);
    const page = await ctx.newPage();
    await page.goto(`${site.url}/shop`);
    const watch = watchStoppedNavigation(page)!;
    watch.close();
    const answered = page.waitForResponse((r) => r.url().includes('/users/sign_out/'));
    page.click('#out', { timeout: 3000 }).catch(() => undefined);
    await answered;
    expect(watch.path).toBeNull();
    await ctx.close();
  });
});
