// The browser is put back to how a journey starts before the next journey (D648). The visitor of the pages loaded after that
// has no session, whatever a journey did: their 401 is the answer to an anonymous visitor.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runFlowPass, type FlowExecutor } from '@smokejumper/core';
import { parseSpec } from '@smokejumper/spec';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { failedRequests } from '../src/failed-requests';

const page = (body: string): string => `<!doctype html><html lang="en"><title>t</title><body><main><h1>Orders</h1>${body}</main></body></html>`;

let browser: Browser;
let site: TestServer;

beforeAll(async () => {
  browser = await connectBrowser();
  site = await startServer({
    routes: {
      '/shop': respond.html(page("<a href=\"/signin\">Sign in</a><script>fetch('/api/track', { method: 'POST' }).then(() => fetch('/api/orders'))</script>")),
      '/signin': respond.html(page('<form method="post" action="/login"><button>Sign in</button></form>')),
      '/login': (_req, res) => {
        res.writeHead(303, { location: '/shop', 'set-cookie': 'sid=1; Path=/' });
        res.end();
      },
      // what the page posts by itself is no sign-in
      '/api/track': respond.json(200, {}),
      '/api/orders': (req, res) => respond.json(req.headers.cookie?.includes('sid=1') === true ? 200 : 401, {})(req, res),
    },
  });
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

/** The first journey signs in by the form of the site; the second one only opens the page that asks for the orders. */
const journeys: FlowExecutor = {
  async run(tab, { flow, setPhase, setOpening }) {
    setPhase(`flow:${flow.id}:0`);
    setOpening?.(true);
    const asked = (): Promise<unknown> => tab.waitForResponse((res) => res.url().endsWith('/api/orders'));
    if (flow.id === 'look') await Promise.all([asked(), tab.goto(`${site.url}/shop`)]);
    else {
      await tab.goto(`${site.url}/signin`);
      setOpening?.(false);
      await Promise.all([asked(), tab.click('button')]);
    }
    return { specId: 'shop', route: '/shop', flowId: flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 0 };
  },
};

describe('a 401 after the browser was put back to how a journey starts', () => {
  it('is advice in the journey after one that signed in, also on a page that posts by itself', async () => {
    const spec = parseSpec('---\nroute: /shop\npurpose: p\nflows:\n  - id: sign-in\n    steps: [Click Sign in]\n  - id: look\n    steps: [Click Orders]\nstatus: approved\n---\n', '/r/specs/shop.md', '/r').spec;
    const result = await runFlowPass({
      browser,
      spec,
      baseURL: site.url,
      width: 1440,
      checks: [failedRequests],
      devServer: false,
      links: { check: async () => ({ status: 200, method: 'HEAD' }) },
      excludes: [],
      runDir: await makeTempDir('sj-reset-'),
      key: 'shop@1440',
      flows: journeys,
      timeouts: { navigationMs: 5000, networkIdleMs: 2000, settleMs: 0 },
      onContext: blockNonLoopback,
    });
    // the control: the load of the pass, the page after the sign-in and the second journey each asked for the orders
    expect(site.requests.filter((request) => request.url === '/api/orders').length).toBe(3);
    // every text of the target: a gating one beside the advice of the first load stands in `alsoSeen`
    const texts = result.findings.flatMap((finding) => [finding, ...(finding.alsoSeen ?? [])]);
    expect([result.findings.map((finding) => finding.target), texts.map((text) => text.gating)]).toEqual([['GET /api/orders 401'], [false]]);
  });
});
