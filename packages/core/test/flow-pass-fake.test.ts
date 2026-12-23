// What a flow pass does around its page, with a browser that is a fake: what it asks by hand before any load, what it
// pictures, and what it does with a file it cannot write. The flows with a real browser are in the browser tests.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import type { Spec } from '@smokejumper/spec';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { runFlowPass, type FlowPassInput } from '../src/flow-pass';
import type { FlowExecutor, Judge } from '../src/types';
import { freshRunDir } from './run-harness';

/** What the browser was asked to do, and where its one tab stands. */
interface Tab {
  at: string;
  loads: string[];
  pictures: number;
}

function fakeBrowser(tab: Tab, over: { load?: (url: string, n: number) => void; stopTrace?: () => void } = {}): Browser {
  const page = {
    on: () => undefined,
    off: () => undefined,
    url: () => tab.at,
    close: async () => undefined,
    goto: async (url: string) => {
      tab.loads.push(url);
      over.load?.(url, tab.loads.length);
      tab.at = url;
      return { status: () => 200 };
    },
    screenshot: async () => void tab.pictures++,
    waitForLoadState: async () => undefined,
    waitForTimeout: async () => undefined,
  };
  const context = {
    route: async () => undefined,
    cookies: async () => [],
    newPage: async () => page,
    close: async () => undefined,
    tracing: { start: async () => undefined, stop: async () => over.stopTrace?.() },
  };
  return { newContext: async () => context } as unknown as Browser;
}

const spec = (route: string, invariants: string[] = []): Spec =>
  ({ id: 'cart', relFile: 'cart.md', lines: {}, frontmatter: { route, flows: [{ id: 'buy', steps: [] }], invariants, checks: {} } }) as unknown as Spec;

const flows = (status: 'passed' | 'failed'): FlowExecutor => ({
  run: async (_page, { flow }) => ({ specId: 'cart', route: '/cart', flowId: flow.id, viewport: 1440, status, attempts: 1, steps: [], modelCalls: 0, durationMs: 0 }),
});

let site: TestServer;
let tab: Tab;

beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html('<p>app</p>'), '/act': respond.redirect('/#/cart?action=delete') } });
});
afterAll(async () => {
  await site.close();
});
beforeEach(() => {
  site.requests.length = 0;
  tab = { at: 'about:blank', loads: [], pictures: 0 };
});

const input = async (over: Partial<FlowPassInput> & { spec: Spec }): Promise<FlowPassInput> => ({
  browser: fakeBrowser(tab),
  baseURL: site.url,
  width: 1440,
  checks: [],
  devServer: false,
  links: { check: async () => ({ status: 200, method: 'HEAD' }) },
  excludes: [],
  runDir: await freshRunDir(),
  key: 'cart@1440',
  flows: flows('passed'),
  ...over,
});

describe('the start page of the flows of a run with credentials', () => {
  it('is not loaded when a redirect leads it to a hash whose query acts', async () => {
    const result = await runFlowPass(await input({ spec: spec('/act'), http: { headers: { 'x-bypass': '1' } }, guardDestructive: true, excludeQuery: ['action=delete'] }));
    expect([tab.loads, site.requests.map((request) => request.url)]).toEqual([[], ['/act']]);
    expect(result.findings.map((finding) => finding.message)).toEqual([expect.stringContaining('acts by its query (/#/cart, crawl.excludeQuery)')]);
  });
});

