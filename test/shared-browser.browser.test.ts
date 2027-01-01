import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from './helpers/browser';
import { launchOwnBrowser, OWN_BROWSER_HOOK_MS } from './helpers/own-browser';

/** The DevTools ports a browser was started with, from its own command line. */
async function devToolsPorts(browser: Browser): Promise<string[]> {
  const session = await browser.newBrowserCDPSession();
  try {
    const { commandLine } = await session.send('SystemInfo.getInfo');
    return commandLine.split(' ').filter((arg) => arg.startsWith('--remote-debugging-port'));
  } finally {
    await session.detach();
  }
}

// A second client on the DevTools port (Lighthouse, `connectOverCDP`) is attached to each new window of the browser too, and can let
// it load before the routes of its own test are set: a request that a guard must stop then reaches the network (D697).
describe('the browser that the test files share', () => {
  let shared: Browser;
  beforeAll(async () => {
    shared = await connectBrowser();
  });
  afterAll(() => shared.close());

  it('has no DevTools port that another client could attach to', async () => {
    expect(await devToolsPorts(shared)).toEqual([]);
  });

  it('is told apart from a browser that has one (positive control)', { timeout: OWN_BROWSER_HOOK_MS }, async () => {
    const own = await launchOwnBrowser();
    try {
      const browser = await chromium.connect(own.wsEndpoint);
      expect(await devToolsPorts(browser)).toEqual([`--remote-debugging-port=${own.cdpPort}`]);
    } finally {
      await own.close();
    }
  });
});
