import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runPagePass, type CheckPlugin, type LinkStatusCache, type PagePassInput, type RawFinding } from '../src/index';

const pagesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');
const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };

/** The bound of one read of the page that the tests give the pass. */
const READ_MS = 1000;
/**
 * Each test takes about 16 s (48 s for the three, measured), over the 10 s a browser test is meant to take. A stalled page
 * answers none of the recorder's reads either, and those have bounds of their own (the 5 s of `RESOURCE_TIMING_READ_MS`
 * and of `READ_SETTLE_MS`) that run before any check reads the page; READ_MS comes on top. This is the most one test may
 * take: without the bound under test the pass never ends.
 */
const TEST_MS = 60_000;

/** A check that reads the page itself, in the phase it is given. */
function readingCheck(phase: 'collect' | 'evaluate'): CheckPlugin {
  return {
    id: 'a11y',
    listener: false,
    create: () => {
      let page: Page | undefined;
      return {
        async setup(p) {
          page = p;
        },
        async collect(p) {
          if (phase === 'collect') await p.evaluate(() => document.title);
        },
        async evaluate() {
          if (phase === 'evaluate') await page?.evaluate(() => document.title);
          return [];
        },
      };
    },
  };
}

const found: RawFinding = { checkId: 'overflow', severity: 'low', gating: false, message: 'from data it already held', target: 'clip:#x' };
/** A check that reads nothing from the page: what it found is still reported once the page is gone. */
const pureCheck: CheckPlugin = {
  id: 'overflow',
  listener: false,
  create: () => ({
    async setup() {},
    async collect() {},
    async evaluate() {
      return [found];
    },
  }),
};

describe('runPagePass on a page whose main thread stops after it loads', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ dir: pagesDir });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  const input = async (over: Partial<PagePassInput> & { checks: CheckPlugin[] }): Promise<PagePassInput> => ({
    browser,
    route: '/stalls',
    url: `${server.url}/stalls.html`,
    width: 1440,
    devServer: false,
    links,
    excludes: [],
    runDir: await makeTempDir('sj-stall-'),
    key: 'stalls@1440',
    onContext: blockNonLoopback,
    timeouts: { networkIdleMs: 1500, settleMs: 50, readMs: READ_MS },
    ...over,
  });

  it('ends the pass with a warning when a check reads the page in collect, and keeps what a check that reads nothing found', async () => {
    const r = await runPagePass(await input({ checks: [readingCheck('collect'), pureCheck] }));
    expect(r.page.status).toBe(200);
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
    expect(r.warnings).toEqual([expect.stringMatching(/^the page did not answer a read within 1 s \(check a11y, collect\); it was closed and its other reads were skipped$/)]);
    // the exit code reads this: a page cannot change it by hanging
    expect(r.page.incomplete).toBeUndefined();
  }, TEST_MS);

  // positive control for the bound: a check that is slow because it works (it probes links) is not a stalled page
  it('waits for a check that takes longer than the bound while the page answers', async () => {
    const slow: CheckPlugin = {
      id: 'broken-links',
      listener: false,
      create: () => ({
        async setup() {},
        async collect() {
          await new Promise((resolve) => setTimeout(resolve, 2.5 * READ_MS));
        },
        async evaluate() {
          return [found];
        },
      }),
    };
    const r = await runPagePass(await input({ url: `${server.url}/basic.html`, checks: [slow] }));
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
    expect(r.warnings).toEqual([]);
    expect(r.page.screenshot).toBe('screenshots/stalls@1440.png');
  }, TEST_MS);

  it('ends the pass with a warning when a check reads the page in evaluate', async () => {
    const r = await runPagePass(await input({ checks: [readingCheck('evaluate'), pureCheck] }));
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
    expect(r.warnings).toEqual([expect.stringMatching(/\(check a11y, evaluate\); it was closed/)]);
    expect(r.page.incomplete).toBeUndefined();
  }, TEST_MS);

  it('ends the pass with a warning when the only read of the page is the list of links', async () => {
    const r = await runPagePass(await input({ checks: [pureCheck] }));
    expect(r.page.status).toBe(200);
    expect(r.links).toEqual([]);
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
    expect(r.warnings).toEqual([expect.stringMatching(/^the page did not answer a read within 1 s \(the links\); it was closed and its other reads were skipped$/)]);
    expect(r.page.incomplete).toBeUndefined();
  }, TEST_MS);
});
