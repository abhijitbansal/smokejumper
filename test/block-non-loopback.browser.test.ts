import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, BrowserContext } from 'playwright';
import { blockNonLoopback, connectBrowser } from './helpers/browser';
import { respond, startServer, type TestServer } from './helpers/static-server';

describe('blockNonLoopback', () => {
  let browser: Browser;
  let server: TestServer;
  let context: BrowserContext;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ routes: { '/': respond.html('<!doctype html><title>t</title>') } });
    context = await browser.newContext();
    await blockNonLoopback(context);
  });
  afterAll(async () => {
    await context.close();
    await browser.close();
    await server.close();
  });

  // hosts that hold a loopback name in a place that is not the host, and one plain outside host
  it.each(['http://outside.test/', 'http://localhost.outside.test/', 'http://localhost@outside.test/', 'http://localhost:80@outside.test/', 'http://127.0.0.1.outside.test/'])(
    'stops %s before it reaches the network',
    async (url) => {
      const page = await context.newPage();
      try {
        await expect(page.goto(url)).rejects.toThrow('ERR_BLOCKED_BY_CLIENT');
      } finally {
        await page.close();
      }
    },
  );

  // What a route cannot stop (D385): the later hops of a redirect, and WebSockets. The shared browser is started with a resolver rule
  // (`LOOPBACK_ONLY_RESOLVER_RULES`), so an outside name fails in the browser. On a machine with no network a name fails to resolve
  // with or without the rule: these tests tell the two apart only when `example.com` resolves, as it does on a developer's computer and on a CI runner.
  it('stops the hop of a redirect that a loopback page sends to an outside host', async () => {
    const hop = await startServer({ routes: { '/hop': respond.redirect('http://example.com/') } });
    const page = await context.newPage();
    try {
      await expect(page.goto(`${hop.url}/hop`)).rejects.toThrow('ERR_NAME_NOT_RESOLVED');
    } finally {
      await page.close();
      await hop.close();
    }
  });

  it('stops a request that no route is asked about: a page of the shared browser with no routes at all', async () => {
    const bare = await browser.newContext();
    const page = await bare.newPage();
    try {
      await expect(page.goto('http://example.com/')).rejects.toThrow('ERR_NAME_NOT_RESOLVED');
    } finally {
      await bare.close();
    }
  });

  it('stops a WebSocket to an outside host', async () => {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    try {
      await cdp.send('Network.enable');
      const failure = new Promise<string>((resolve) => {
        cdp.on('Network.webSocketFrameError', (event) => resolve(event.errorMessage));
        cdp.on('Network.webSocketClosed', () => resolve('closed'));
      });
      await page.goto(`${server.url}/`);
      await page.evaluate(() => {
        new WebSocket('ws://example.com/socket');
      });
      expect(await failure).toContain('ERR_NAME_NOT_RESOLVED');
    } finally {
      await cdp.detach();
      await page.close();
    }
  });

  // a bare context: the route of `blockNonLoopback` aborts `www.localhost`, which is not one of its loopback hosts
  it('lets a page on a *.localhost name load (control: the rule excludes the loopback names)', async () => {
    const bare = await browser.newContext();
    try {
      const page = await bare.newPage();
      expect((await page.goto(`http://www.localhost:${server.port}/`))?.status()).toBe(200);
    } finally {
      await bare.close();
    }
  });

  it('lets a loopback page load (control)', async () => {
    const page = await context.newPage();
    try {
      expect((await page.goto(`${server.url}/`))?.status()).toBe(200);
    } finally {
      await page.close();
    }
  });
});
