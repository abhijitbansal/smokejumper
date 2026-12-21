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

  it('lets a loopback page load (control)', async () => {
    const page = await context.newPage();
    try {
      expect((await page.goto(`${server.url}/`))?.status()).toBe(200);
    } finally {
      await page.close();
    }
  });
});
