import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runFlowPass, type Judge } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { client, executor, spec } from './flow-executor-harness';
import { fakeModel } from './helpers/fake-model';

/** A hash app's page: what was added lives in memory only, so it is there for as long as the document is. */
const APP = `<!doctype html><html lang="en"><title>p</title><body><main><p id="items">Items: 0</p><button id="add">Add</button></main>
<script>let n = 0; document.getElementById('add').onclick = () => { n++; document.getElementById('items').textContent = 'Items: ' + n; };</script>`;

const ADD = (id: string) => `  - id: ${id}\n    steps:\n      - Click Add\n    expect: 'shows "Items: 1"'\n`;

describe('a flow on a hash route starts from a fresh document', () => {
  let browser: Browser;
  let server: TestServer;
  let loads = 0;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      routes: {
        // one request per document load: a change after the "#" asks the server for nothing
        '/app/': (req, res) => {
          loads++;
          respond.html(APP)(req, res);
        },
      },
    });
  });
  beforeEach(() => {
    loads = 0;
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  /** A tab that already shows the route, as the flow pass leaves it for the first flow. */
  async function openRoute() {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/app/#/cart`);
    return { context, page };
  }
  const input = (s: ReturnType<typeof spec>, index: number) => ({ spec: s, flow: s.frontmatter.flows[index]!, baseURL: server.url, setPhase: () => {}, runDir: '/unused' });

  it('the second flow of a spec does not find what the first one left', async () => {
    const s = spec('app/#/cart', `${ADD('first')}${ADD('second')}`);
    const flows = executor(await makeTempDir('sj-flow-'), null);
    const { context, page } = await openRoute();
    try {
      expect((await flows.run(page, input(s, 0))).status).toBe('passed');
      expect((await flows.run(page, input(s, 1))).status).toBe('passed');
      // the tab's own load, then one for each flow
      expect(loads).toBe(3);
    } finally {
      await context.close();
    }
  });

  it('the retry after a failed step does not find what the first attempt left', async () => {
    const s = spec('app/#/cart', '  - id: nowhere\n    steps:\n      - Click Add\n      - Click Nowhere\n');
    const fake = fakeModel([{ when: 'Click Nowhere', reply: { actions: [{ kind: 'click', target: { role: 'button', name: 'Nowhere' } }] } }]);
    const flows = executor(await makeTempDir('sj-flow-'), client(fake));
    const { context, page } = await openRoute();
    try {
      expect(await flows.run(page, input(s, 0))).toMatchObject({ status: 'failed', attempts: 2 });
      expect(await page.locator('#items').textContent()).toBe('Items: 1');
      expect(loads).toBe(3);
    } finally {
      await context.close();
    }
  });

  it('the judge reads the route as it loads, not as the flow left it', async () => {
    const s = spec('app/#/cart', ADD('add'), 'invariants:\n  - The cart starts empty\n');
    const runDir = await makeTempDir('sj-flow-');
    const seen: Array<string | null> = [];
    const judge: Judge = {
      judge: async (page) => {
        seen.push(await page.locator('#items').textContent());
        return [{ specId: s.id, route: s.frontmatter.route, invariant: 'The cart starts empty', verdict: 'pass', reason: 'r', evidence: {} }];
      },
    };
    const result = await runFlowPass({
      browser, spec: s, baseURL: server.url, width: 1440, checks: [], devServer: false, excludes: [], runDir, key: 'flow@1440-flows',
      links: { check: async () => ({ status: 200, method: 'HEAD' }) },
      onContext: blockNonLoopback, timeouts: { networkIdleMs: 1500, settleMs: 0 },
      flows: executor(await makeTempDir('sj-cache-'), null), judge,
    });
    expect(result.flows.map((f) => f.status)).toEqual(['passed']);
    expect(seen).toEqual(['Items: 0']);
    // the pass's own load, the flow's and the judge's
    expect(loads).toBe(3);
  });
});
