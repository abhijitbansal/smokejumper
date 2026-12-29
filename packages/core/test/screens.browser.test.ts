import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSpec, screensOf } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executeRun, silentLogger, type CheckPlugin, type FlowExecutor, type RunPlan } from '../src/index';
import { flowResult, FLOWS } from './flow-pass-harness';

/** A page that is laid out at the width of the screen, so `innerWidth` and `innerHeight` are the screen's own. */
const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>s</title></head><body><main><h1>Shop</h1></main></body></html>';

const sizeOf = (page: Page): Promise<string> => page.evaluate(() => `${window.innerWidth}x${window.innerHeight}`);

/** Records the size of the window of every page pass. */
const sizeReader = (seen: string[]): CheckPlugin => ({
  id: 'overflow',
  listener: false,
  create: () => {
    let page: Page;
    return {
      async setup(p) {
        page = p;
      },
      async collect() {
        seen.push(await sizeOf(page));
      },
      async evaluate() {
        return [];
      },
    };
  },
});

describe('the size a page is opened at (D411)', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ routes: { '/shop': respond.html(PAGE) } });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  const SCREENS = screensOf(['phone', 'tablet', { name: 'classic', width: 1600, ratio: '4:3' }, { name: 'short', width: 1000, height: 700 }]);

  /** The window sizes of the page passes and of the flow pass of one spec of `/shop` at `widths`. */
  async function sizes(widths: number[]): Promise<{ pages: string[]; flows: string[] }> {
    const spec = parseSpec(`---\nroute: /shop\npurpose: p\nflows:\n${FLOWS}status: approved\n---\n`, '/r/specs/shop.md', '/r').spec;
    const pages: string[] = [];
    const flowSizes: string[] = [];
    const flows: FlowExecutor = {
      async run(page, input) {
        await page.goto(`${server.url}/shop`); // as a real flow does: a later one is handed a blank tab (D648)
        flowSizes.push(await sizeOf(page));
        return flowResult(input.flow.id, 'passed');
      },
    };
    const plan: RunPlan = {
      mode: 'run', baseURL: server.url, targets: [{ spec, url: '/shop', viewports: widths, flowViewport: null }], specs: [spec], excludes: [],
      concurrency: 1, devServer: false, runDir: await makeTempDir('sj-screens-'), deadline: Date.now() + 60_000, screens: SCREENS,
    };
    const outcome = await executeRun(plan, { checks: [sizeReader(pages)], log: silentLogger, browser, flows });
    expect(outcome.warnings).toEqual([]);
    return { pages: pages.sort(), flows: flowSizes };
  }

  it.each([
    ['a preset screen', 768, '768x1024'],
    ['a screen with a ratio of the project', 1600, '1600x1200'],
    ["a spec's own width that the config has a screen of", 1000, '1000x700'],
    ["a spec's own width that the config has no screen of", 1100, '1100x900'],
    ['a phone preset', 375, '375x812'],
  ])('opens a page pass and a flow pass at %s', async (_what, width, size) => {
    expect(await sizes([width])).toEqual({ pages: [size], flows: [size, size] });
  });

  it('opens every page of a crawl at the height of its screen', async () => {
    const seen: string[] = [];
    const plan: RunPlan = {
      mode: 'crawl', baseURL: server.url, targets: [], specs: [], excludes: [], concurrency: 1, devServer: false,
      crawl: { startURL: `${server.url}/shop`, maxPages: 1, excludes: [], viewports: [768, 1600] },
      runDir: await makeTempDir('sj-screens-'), deadline: Date.now() + 60_000, screens: SCREENS,
    };
    await executeRun(plan, { checks: [sizeReader(seen)], log: silentLogger, browser });
    expect(seen.sort()).toEqual(['1600x1200', '768x1024']);
  });
});
