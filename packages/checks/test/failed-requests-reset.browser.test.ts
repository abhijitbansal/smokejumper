// The browser is put back to how a journey starts before the next journey and before the judge (D648). The visitor of the
// pages loaded after that has no session, whatever a journey did: their 401 is the answer to an anonymous visitor.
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
      '/shop': respond.html(page("<a href=\"/signin\">Sign in</a><script>fetch('/api/orders')</script>")),
      '/signin': respond.html(page('<form method="post" action="/login"><button>Sign in</button></form>')),
      '/login': (_req, res) => {
        res.writeHead(303, { location: '/shop', 'set-cookie': 'sid=1; Path=/' });
        res.end();
      },
      '/api/orders': (req, res) => respond.json(req.headers.cookie?.includes('sid=1') === true ? 200 : 401, {})(req, res),
    },
  });
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

/** Signs in by the form of the site, as a journey does, and ends on the page that asks for the orders. */
const signsIn: FlowExecutor = {
  async run(tab, { flow, setPhase }) {
    setPhase(`flow:${flow.id}:0`);
    await tab.goto(`${site.url}/signin`);
    await Promise.all([tab.waitForResponse((res) => res.url().endsWith('/api/orders')), tab.click('button')]);
    return { specId: 'shop', route: '/shop', flowId: flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 0 };
  },
};

describe('a 401 after the browser was put back to how a journey starts', () => {
  it('is advice on the page that the judge reads after a journey that signed in', async () => {
    const spec = parseSpec('---\nroute: /shop\npurpose: p\ninvariants:\n  - The orders are listed\nflows:\n  - id: sign-in\n    steps: [Click Sign in]\nstatus: approved\n---\n', '/r/specs/shop.md', '/r').spec;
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
      flows: signsIn,
      judge: { judge: async () => [] },
      timeouts: { navigationMs: 5000, networkIdleMs: 2000, settleMs: 0 },
      onContext: blockNonLoopback,
    });
    // the control: the judge's load was asked for the orders with no session
    expect(site.requests.filter((request) => request.url === '/api/orders').length).toBeGreaterThanOrEqual(3);
    // every text of the target: a gating one beside the advice of the first load stands in `alsoSeen`
    const texts = result.findings.flatMap((finding) => [finding, ...(finding.alsoSeen ?? [])]);
    expect([result.findings.map((finding) => finding.target), texts.map((text) => text.gating)]).toEqual([['GET /api/orders 401'], [false]]);
  });
});
