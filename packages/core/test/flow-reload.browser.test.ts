// A real browser leaves the tab of a hash page on `about:blank` when the reload after the flows gets no answer
// (`loadDocument`), and the flow pass takes no evidence picture of that empty tab. What the pass does with such a tab is
// in flow-pass-fake.test.ts; only a browser shows that the tab is in fact left there.
import type { ServerResponse } from 'node:http';
import type { Browser } from 'playwright';
import type { Spec } from '@smokejumper/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { runFlowPass } from '../src/flow-pass';
import { freshRunDir } from './run-harness';

let browser: Browser;
let site: TestServer;
/** the answers that were never given, ended when the test is over */
const held: ServerResponse[] = [];
/** from then on the page gets no answer: what loads it next is the reload after the flows */
let flowsRan = false;

beforeAll(async () => {
  browser = await connectBrowser();
  site = await startServer({
    routes: {
      '/': (_req, res) => {
        if (flowsRan) return void held.push(res);
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><title>Cart</title><h1>Cart</h1>');
      },
    },
  });
});
afterAll(async () => {
  for (const res of held) res.end();
  await site.close();
  await browser.close();
});

const spec = { id: 'cart', relFile: 'cart.md', lines: {}, frontmatter: { route: '/#/cart', flows: [{ id: 'buy', steps: [] }], invariants: ['the total is right'], checks: {} } } as unknown as Spec;

describe('a flow pass whose reload of a hash page gets no answer', () => {
  it('takes no picture of the empty tab', async () => {
    const result = await runFlowPass({
      browser,
      spec,
      baseURL: site.url,
      width: 1440,
      checks: [],
      devServer: false,
      links: { check: async () => ({ status: 200, method: 'HEAD' }) },
      excludes: [],
      runDir: await freshRunDir(),
      key: 'cart@1440',
      flows: {
        run: async (_page, { flow }) => {
          flowsRan = true;
          return { specId: 'cart', route: '/#/cart', flowId: flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 0 };
        },
      },
      judge: { judge: async () => [] },
      timeouts: { navigationMs: 3000, networkIdleMs: 2000, settleMs: 0 },
      onContext: blockNonLoopback,
    });

    expect(held.length).toBeGreaterThan(0);
    expect(result.warnings).toContainEqual(expect.stringContaining('judge skipped for cart: could not reload'));
    expect(result.page.screenshot).toBeUndefined();
  });
});
