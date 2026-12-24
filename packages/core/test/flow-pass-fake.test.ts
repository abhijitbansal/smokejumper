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

describe('the flows of a spec', () => {
  it('are run with the parameters that act, so that a step takes no such link on its own', async () => {
    const given: unknown[] = [];
    const executor: FlowExecutor = {
      run: async (page, run) => {
        given.push(run.excludeQuery);
        return flows('passed').run(page, run);
      },
    };
    await runFlowPass(await input({ spec: spec('/cart'), flows: executor, excludeQuery: ['action=delete'] }));
    expect(given).toEqual([['action=delete']]);
  });
});

/** Fails the second time `address` is loaded, as when the server gives the reload after the flows no answer. */
const failsOnReload = (address: string) => {
  let seen = 0;
  return (url: string): void => {
    if (url === address && ++seen === 2) throw new Error('Timeout 30000ms exceeded');
  };
};
const judge: Judge = { judge: async () => [] };

describe('the evidence of a flow pass whose reload after the flows failed', () => {
  const run = async (route: string): Promise<Awaited<ReturnType<typeof runFlowPass>>> =>
    runFlowPass(await input({ spec: spec(route, ['the total is right']), browser: fakeBrowser(tab, { load: failsOnReload(`${site.url}${route}`) }), flows: flows('failed'), judge }));

  it('has no picture of the empty page that the tab of a hash page is left on', async () => {
    const result = await run('/#/cart');
    expect([tab.at, tab.pictures, result.page.screenshot]).toEqual(['about:blank', 0, undefined]);
    expect(result.findings.map((finding) => Object.keys(finding.evidence).sort())).toEqual([['requestLog', 'trace']]);
  });

  it('keeps the picture of an ordinary page, which still shows where the flows left it', async () => {
    const result = await run('/cart');
    expect([tab.pictures, result.page.screenshot]).toEqual([1, 'screenshots/cart@1440.png']);
  });
});

describe('a flow pass that cannot write its files', () => {
  it('says so, names neither file, and keeps its findings', async () => {
    const runDir = await freshRunDir();
    // a folder where the request log goes: the write fails with EISDIR
    await mkdir(join(runDir, 'requests', 'cart@1440.json'), { recursive: true });
    const stopTrace = (): void => {
      throw new Error('tracing.stop: ENOSPC: no space left on device');
    };
    const result = await runFlowPass(await input({ spec: spec('/cart'), runDir, browser: fakeBrowser(tab, { stopTrace }), flows: flows('failed') }));
    expect(result.warnings).toEqual(['the request log could not be saved (EISDIR)', 'the trace could not be saved (ENOSPC)']);
    expect([result.page.requestLog, result.page.trace]).toEqual([undefined, undefined]);
    expect(result.findings.map((finding) => [finding.checkId, Object.keys(finding.evidence)])).toEqual([['flow', ['screenshot']]]);
  });

  it('names both on the page and on the finding when it can write them', async () => {
    const result = await runFlowPass(await input({ spec: spec('/cart'), flows: flows('failed') }));
    expect([result.page.requestLog, result.page.trace]).toEqual(['requests/cart@1440.json', 'traces/cart@1440.zip']);
    expect(result.findings.map((finding) => Object.keys(finding.evidence).sort())).toEqual([['requestLog', 'screenshot', 'trace']]);
  });
});


describe('an address that a flow step was not allowed to open', () => {
  it('is among the skipped paths of the pass, masked like the others', async () => {
    const refusing: FlowExecutor = {
      run: async (page, run) => {
        run.noteSkipped?.('/#/logout');
        run.noteSkipped?.('/account/9f8e7d6c5b4a39281706/delete');
        return flows('failed').run(page, run);
      },
    };

    const result = await runFlowPass(await input({ spec: spec('/cart'), guardDestructive: true, flows: refusing }));

    expect(result.page.skippedPaths).toEqual(['/#/logout', '/account/REDACTED/delete']);
  });
});
