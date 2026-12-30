// A journey that failed is tried once more. The second attempt starts as the first did: what the first left in the browser,
// such as a closed cookie notice, is cleared, or the second fails at another step and hides why the journey failed.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runFlowPass } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executor, spec } from './flow-executor-harness';

const PAGE = `<!doctype html><html lang="en"><title>t</title><body><main><h1>Shop</h1>
<button id="notice" onclick="localStorage.accepted = '1'; this.remove()">Accept cookies</button><button disabled>Buy</button></main>
<script>if (localStorage.accepted) document.getElementById('notice').remove()</script></body></html>`;

let browser: Browser;
let site: TestServer;

beforeAll(async () => {
  browser = await connectBrowser();
  site = await startServer({ routes: { '/shop': respond.html(PAGE) } });
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

describe('the second attempt of a journey', () => {
  it('starts with none of what the first left, and fails where the first failed', async () => {
    const shop = spec('shop', `  - id: buy\n    steps:\n      - Click "Accept cookies"\n      - Click "Buy"\n`);
    const result = await runFlowPass({
      browser,
      spec: shop,
      baseURL: site.url,
      width: 1440,
      checks: [],
      devServer: false,
      links: { check: async () => ({ status: 200, method: 'HEAD' }) },
      excludes: [],
      runDir: await makeTempDir('sj-restart-'),
      key: 'shop@1440',
      flows: executor(await makeTempDir('sj-restart-cache-'), null),
      timeouts: { navigationMs: 5000, networkIdleMs: 2000, settleMs: 0 },
      onContext: blockNonLoopback,
    });

    expect(result.flows).toMatchObject([{ status: 'failed', attempts: 2, steps: [{ status: 'passed' }, { status: 'failed' }] }]);
    expect(result.warnings).toEqual([]);
  });

  /** One run of a journey that fails at its second step, or passes, with `restart` recorded. */
  async function run(steps: string[], answer: boolean) {
    const context = await browser.newContext();
    try {
      await blockNonLoopback(context);
      let restarts = 0;
      const shop = spec('shop', `  - id: buy\n    steps:\n${steps.map((step) => `      - ${step}\n`).join('')}`);
      const result = await executor(await makeTempDir('sj-restart-cache-'), null).run(await context.newPage(), {
        spec: shop,
        flow: shop.frontmatter.flows[0]!,
        baseURL: site.url,
        setPhase: () => undefined,
        runDir: '/unused',
        restart: async () => (restarts++, answer),
      });
      return { result, restarts };
    } finally {
      await context.close();
    }
  }

  it('is not made in a browser that cannot be reset: the first one stands', async () => {
    const { result, restarts } = await run(['Click "Buy"'], false);
    expect([restarts, result.status, result.attempts]).toEqual([1, 'failed', 1]);
  });

  it('asks for no reset after a journey that passed', async () => {
    const { result, restarts } = await run(['Click "Accept cookies"'], true);
    expect([restarts, result.status, result.attempts]).toEqual([0, 'passed', 1]);
  });
});
