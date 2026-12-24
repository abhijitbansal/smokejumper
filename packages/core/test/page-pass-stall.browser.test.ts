import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runPagePass, type CheckPlugin, type LinkStatusCache, type PagePassInput, type PagePassResult, type RawFinding } from '../src/index';

const pagesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');
const links: LinkStatusCache = { check: async () => ({ status: 200, method: 'HEAD' }) };

/**
 * The bound of one read of the page that the tests give the pass. A read of a healthy page answers in milliseconds; a test
 * that races a timer against it keeps the two at least 1 s apart, so no result depends on how loaded the machine is.
 */
const READ_MS = 2000;
/** The same bound on `/stalls`, whose main thread never answers again: no healthy read races it there, so it is short. */
const STALL_READ_MS = 1000;
/**
 * A stalled page answers none of the recorder's reads either, and those have a bound of their own (`READ_SETTLE_MS`, 5 s),
 * which such a pass runs out once. The shared pass below keeps it, as a real run does; the other tests are about what comes
 * after it, so they shorten it.
 */
const LOG_READ_MS = 250;
/** The timeouts of a pass on `/stalls`. */
const STALLS = { networkIdleMs: 1500, settleMs: 50, logReadMs: LOG_READ_MS, readMs: STALL_READ_MS };
/** The most one test may take: without the bound under test the pass never ends. */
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
  listener: true,
  create: () => ({
    async setup() {},
    async collect() {},
    async evaluate() {
      return [found];
    },
  }),
};

// a check says whether it needs the page (D292); core knows no check id. This one reads the page, tells in its warnings what
// it could not read, and reports from what it already holds
const advisory = (id: 'perf' | 'security', over: { needsPage?: boolean } = { needsPage: false }): CheckPlugin => ({
  id,
  listener: false,
  ...over,
  create: () => {
    const notes: string[] = [];
    return {
      async setup() {},
      async collect(p) {
        try {
          await p.evaluate(() => document.title);
        } catch (e) {
          notes.push(`${id}: the page could not be read: ${(e as Error).message.split('\n')[0]}`);
        }
      },
      async evaluate() {
        return [{ ...found, checkId: id, message: `${id} from what it holds` }];
      },
      warnings: () => notes,
    };
  },
});

const withMetrics = (plugin: CheckPlugin, metrics: Record<string, number>): CheckPlugin => ({ ...plugin, create: (ctx) => ({ ...plugin.create(ctx), metrics: () => metrics }) });

// what a check holds after a read that did not finish is half a result: an empty axe run would read as "no violations"
const halfRead: CheckPlugin = {
  id: 'a11y',
  listener: false,
  create: () => ({
    async setup() {},
    async collect(p) {
      await p.evaluate(() => document.title);
    },
    async evaluate() {
      return [{ ...found, checkId: 'a11y', message: 'from half a read' }];
    },
  }),
};

/**
 * Resolves once the pass has had the answer to the next read of `p`: while a check is pending, that read is the probe of
 * the pass, which it makes after `readMs`. `answer` stands in for the page; without it the page answers.
 */
function probed(p: Page, answer?: () => Promise<unknown>): Promise<void> {
  const stubbed = p as unknown as { evaluate: (...args: unknown[]) => Promise<unknown> };
  const real = stubbed.evaluate.bind(p);
  return new Promise((resolve) => {
    // a macrotask later, so that what the pass does with the answer runs first: it has taken it for a stall, or not
    const done = (): void => void setImmediate(resolve);
    stubbed.evaluate = (...args) => {
      stubbed.evaluate = real;
      const read = answer ? answer() : real(...args);
      void read.then(done, done);
      return read;
    };
  });
}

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
    timeouts: { networkIdleMs: 1500, settleMs: 50, logReadMs: LOG_READ_MS, readMs: READ_MS },
    ...over,
  });

  describe('one pass whose first check is stalled in collect', () => {
    let r: PagePassResult;
    beforeAll(async () => {
      const checks = [
        withMetrics(halfRead, { partial: 1 }),
        { ...readingCheck('collect'), id: 'broken-links' as const },
        advisory('security', {}),
        advisory('perf'),
        withMetrics(pureCheck, { kept: 2 }),
      ];
      // the log bound keeps the product's value here, so one pass runs as a real one does
      r = await runPagePass(await input({ checks, timeouts: { networkIdleMs: 1500, settleMs: 50, readMs: STALL_READ_MS } }));
    }, TEST_MS);

    it('ends the pass with a warning when a check reads the page in collect, and keeps what a check that reads nothing found', () => {
      expect(r.page.status).toBe(200);
      expect(r.findings.map((f) => f.message)).toEqual(['perf from what it holds', 'from data it already held']);
      expect(r.warnings).toEqual([
        expect.stringMatching(/^the page did not answer a read within 1 s \(check a11y, collect\); it was closed and its other reads were skipped$/),
        expect.stringMatching(/^perf: the page could not be read: /),
      ]);
      // the check that could not finish is incomplete, so the run exits 3 (the rule for a check that threw) and JUnit shows an error; the check that read nothing finished
      expect(r.page.incomplete).toEqual(['a11y', 'broken-links', 'security']);
      // the listener answered after the stall, from what it had heard: its list may be short, so the page says so
      expect(r.page.capped).toEqual(['overflow', 'perf']);
    });

    it('marks a check that reads the page after the stall as incomplete too, and not one that reads nothing', () => {
      expect(r.page.incomplete).toEqual(['a11y', 'broken-links', 'security']);
      expect(r.findings.map((f) => f.message)).toEqual(['perf from what it holds', 'from data it already held']);
      // one line says the page stalled, and no check after it adds one; `perf` says on its own what it did not read
      expect(r.warnings.filter((w) => !w.startsWith('perf: '))).toHaveLength(1);
    });

    it('does not mark a check incomplete that needs no page, when the page stalled before it ran, and keeps what it reports', () => {
      expect(r.page.incomplete).toEqual(['a11y', 'broken-links', 'security']);
      expect(r.page.capped).toEqual(['overflow', 'perf']);
      expect(r.findings.filter((f) => f.checkId === 'perf').map((f) => f.message)).toEqual(['perf from what it holds']);
      expect(r.warnings.filter((w) => w.startsWith('perf: the page could not be read'))).toHaveLength(1);
    });

    // the rule is the check's own, not a list of ids: a check named `security` that does not say it needs no page is incomplete
    it('marks a check incomplete that does not say it needs no page, whatever its id', () => {
      expect(r.page.incomplete).toEqual(['a11y', 'broken-links', 'security']);
      expect(r.findings.filter((f) => f.checkId === 'security')).toEqual([]);
    });

    it('does not evaluate a check whose collect did not finish', () => {
      expect(r.findings.map((f) => f.message)).toEqual(['perf from what it holds', 'from data it already held']);
      expect(r.page.incomplete).toEqual(['a11y', 'broken-links', 'security']);
    });

    // what a check holds after a read that did not finish is half a number: it is not put on the page
    it('puts the metrics of a check that did not finish on no page, and keeps those of one that did', () => {
      expect(r.page.metrics).toEqual({ kept: 2 });
      expect(r.page.incomplete).toEqual(['a11y', 'broken-links', 'security']);
    });

    // axe has its own timer (15 s) under the stall bound (20 s): which one fires first must not change the result
    it('marks the check incomplete whether it gives up before the stall is found or the stall is found in it', async () => {
      const givesUp: CheckPlugin = {
        id: 'a11y',
        listener: false,
        create: () => ({
          async setup() {},
          async collect(p) {
            const own = new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('axe did not finish within 15000 ms')), 300));
            await Promise.race([p.evaluate(() => document.title), own]);
          },
          async evaluate() {
            return [];
          },
        }),
      };
      const early = await runPagePass(await input({ checks: [givesUp, pureCheck] }));
      // the shared pass is the other order: the stall was found in `a11y`, and two later checks that read are incomplete too
      expect([early.page.incomplete, r.page.incomplete]).toEqual([['a11y'], ['a11y', 'broken-links', 'security']]);
      // each case took the path its name says: the 300 ms timer is 1.7 s ahead of the read bound, so it always fires first
      expect(early.warnings).toContain('check a11y failed during collect: axe did not finish within 15000 ms');
      expect(r.warnings.filter((w) => w.includes('failed during collect'))).toEqual([]);
      // the page is stalled either way, and says so
      expect(early.warnings.filter((w) => w.includes('did not answer a read'))).toHaveLength(1);
      expect(r.warnings.filter((w) => w.includes('did not answer a read'))).toHaveLength(1);
    }, TEST_MS);
  });

  // positive control for the bound: a check that is slow because it works (it probes links) is not a stalled page
  it('waits for a check that takes longer than the bound while the page answers', async () => {
    const slow: CheckPlugin = {
      id: 'broken-links',
      listener: false,
      create: () => ({
        async setup() {},
        // longer than the bound: it ends only when the pass has probed the page, which it does after `readMs`
        async collect(p) {
          await probed(p);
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
    const r = await runPagePass(await input({ checks: [readingCheck('evaluate'), pureCheck], timeouts: STALLS }));
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
    expect(r.warnings).toEqual([expect.stringMatching(/\(check a11y, evaluate\); it was closed/)]);
    expect(r.page.incomplete).toEqual(['a11y']);
  }, TEST_MS);

  it('ends the pass with a warning when the only read of the page is the list of links', async () => {
    const r = await runPagePass(await input({ checks: [pureCheck], timeouts: STALLS }));
    expect(r.page.status).toBe(200);
    expect(r.links).toEqual([]);
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
    expect(r.warnings).toEqual([expect.stringMatching(/^the page did not answer a read within 1 s \(the links\); it was closed and its other reads were skipped$/)]);
    // every check finished: the stall lost the links, which is no check's result
    expect(r.page.incomplete).toBeUndefined();
    expect(r.page.capped).toBeUndefined();
  }, TEST_MS);

  it('does not mark a check incomplete that needs no page, whose own read stalled, and still asks it for what it holds', async () => {
    const r = await runPagePass(await input({ checks: [advisory('security')], timeouts: STALLS }));
    expect(r.warnings).toEqual([expect.stringMatching(/\(check security, collect\); it was closed/)]);
    expect(r.page.incomplete).toBeUndefined();
    expect(r.page.capped).toEqual(['security']);
    expect(r.findings.map((f) => f.message)).toEqual(['security from what it holds']);
  }, TEST_MS);

  // a page that is closed, or that navigates, answers a read with an error at once: that is no hang
  it('does not take a closed page for a stalled one: the check that could not finish is incomplete and the warning says the page was closed', async () => {
    const closes: CheckPlugin = {
      id: 'broken-links',
      listener: false,
      create: () => ({
        async setup() {},
        async collect(p) {
          await p.close();
          await new Promise((resolve) => setTimeout(resolve, 2.5 * READ_MS));
        },
        async evaluate() {
          return [];
        },
      }),
    };
    const r = await runPagePass(await input({ url: `${server.url}/basic.html`, checks: [closes] }));
    expect(r.warnings.filter((w) => w.includes('did not answer a read'))).toEqual([]);
    expect(r.warnings).toContain('check broken-links failed during collect: the page was closed while the check ran');
    expect(r.page.incomplete).toEqual(['broken-links']);
  }, TEST_MS);

  // a navigation answers a read with an error at the moment it commits, and the page answers again after it
  it('does not take a page that navigates while a check runs for a stalled one', async () => {
    const navigates: CheckPlugin = {
      id: 'broken-links',
      listener: false,
      create: () => ({
        async setup() {},
        async collect(p) {
          await p.evaluate(() => {
            location.href = '/basic.html';
          });
          // ends with the probe that follows: the navigation is long done by then
          await probed(p);
        },
        async evaluate() {
          return [];
        },
      }),
    };
    const r = await runPagePass(await input({ url: `${server.url}/basic.html`, checks: [navigates] }));
    expect(r.warnings.filter((w) => w.includes('did not answer a read'))).toEqual([]);
    expect(r.page.incomplete).toBeUndefined();
  }, TEST_MS);

  // the probe that a pending check brings about fails fast with an error of its own (here the one a navigation gives): only
  // the lack of an answer is a stall, and an error is an answer
  it('does not take a page for a stalled one when the probe fails with an error that is no timeout', async () => {
    const probeFails: CheckPlugin = {
      id: 'broken-links',
      listener: false,
      create: () => ({
        async setup() {},
        async collect(p) {
          await probed(p, () => Promise.reject(new Error('Execution context was destroyed, most likely because of a navigation')));
        },
        async evaluate() {
          return [found];
        },
      }),
    };
    const r = await runPagePass(await input({ url: `${server.url}/basic.html`, checks: [probeFails] }));
    expect(r.warnings).toEqual([]);
    expect(r.page.incomplete).toBeUndefined();
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
  }, TEST_MS);

  // a check that holds its own promise and never ends, on a page that answers every read, is not waited for for ever
  it('ends a check that never finishes on a page that answers, as one that did not complete', async () => {
    const hangs: CheckPlugin = {
      id: 'broken-links',
      listener: false,
      create: () => ({
        async setup() {},
        collect: () => new Promise<void>(() => undefined),
        async evaluate() {
          return [found];
        },
      }),
    };
    const r = await runPagePass(await input({ url: `${server.url}/basic.html`, checks: [hangs], timeouts: { networkIdleMs: 1500, settleMs: 50, logReadMs: LOG_READ_MS, readMs: READ_MS, phaseMs: 2 * READ_MS } }));
    expect(r.warnings).toEqual(['check broken-links failed during collect: the check did not finish within 4 s although the page answers']);
    expect(r.page.incomplete).toEqual(['broken-links']);
    // its evaluate would have worked from half a collect
    expect(r.findings).toEqual([]);
  }, TEST_MS);

  // Playwright waits for a value that a page function returns when it has a `then` method: a page that gives every object (or
  // array) one makes each read that returns an object wait for ever, while a read that returns `true` still answers. The
  // pass must call that page stalled, not wait for a check on a page that "answers".
  it.each([
    { name: 'an object', on: 'object', read: () => ({ title: document.title }) },
    { name: 'an array', on: 'array', read: () => [document.title] },
  ])('takes a page whose reads of $name never come back for a stalled one, though a read of `true` answers', async ({ on, read }) => {
    const reads: CheckPlugin = {
      id: 'a11y',
      listener: false,
      create: () => ({
        async setup() {},
        async collect(p) {
          await p.evaluate(read as () => unknown);
        },
        async evaluate() {
          return [];
        },
      }),
    };
    // `phaseMs` is short so that the old behaviour, which waits for it, ends within the test; the new one never reaches it
    const r = await runPagePass(
      await input({ url: `${server.url}/poisoned-then.html?on=${on}`, checks: [reads, pureCheck], timeouts: { networkIdleMs: 1500, settleMs: 50, logReadMs: LOG_READ_MS, readMs: READ_MS, phaseMs: 3 * READ_MS } }),
    );
    expect(r.warnings.filter((w) => w.includes('did not answer a read'))).toEqual([expect.stringMatching(/\(check a11y, collect\); it was closed/)]);
    expect(r.warnings.filter((w) => w.includes('although the page answers'))).toEqual([]);
    expect(r.page.incomplete).toEqual(['a11y']);
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
  }, TEST_MS);

  // each check may wait `phaseMs`, and a pass of many such checks may not hold the run for the sum of them
  it('gives all the checks of one pass one bound to wait on a page that answers', async () => {
    const hangs = (id: 'broken-links' | 'vitals'): CheckPlugin => ({
      id,
      listener: false,
      create: () => ({
        async setup() {},
        collect: () => new Promise<void>(() => undefined),
        async evaluate() {
          return [];
        },
      }),
    });
    const timeouts = { networkIdleMs: 1500, settleMs: 50, logReadMs: LOG_READ_MS, readMs: READ_MS, phaseMs: 100 * READ_MS, passMs: 2 * READ_MS };
    const r = await runPagePass(await input({ url: `${server.url}/basic.html`, checks: [hangs('broken-links'), hangs('vitals')], timeouts }));
    expect(r.warnings).toEqual([
      'check broken-links failed during collect: the page pass did not finish within 4 s although the page answers',
      'check vitals failed during collect: the page pass did not finish within 4 s although the page answers',
    ]);
    expect(r.page.incomplete).toEqual(['broken-links', 'vitals']);
  }, TEST_MS);

  it('says the trace could not be closed, not saved, when no finding asked for one', async () => {
    const hangingTrace = async (context: BrowserContext): Promise<void> => {
      await blockNonLoopback(context);
      context.tracing.stop = () => new Promise<void>(() => undefined);
    };
    const r = await runPagePass(await input({ url: `${server.url}/basic.html`, checks: [], onContext: hangingTrace, timeouts: { networkIdleMs: 1500, settleMs: 50, logReadMs: LOG_READ_MS, readMs: READ_MS, traceMs: READ_MS } }));
    expect(r.warnings).toEqual(['the trace could not be closed: no answer within 2 s']);
    expect(r.page.trace).toBeUndefined();
  }, TEST_MS);

  it('ends the pass with a warning when the trace cannot be saved, and names no trace', async () => {
    const hangingTrace = async (context: BrowserContext): Promise<void> => {
      await blockNonLoopback(context);
      context.tracing.stop = () => new Promise<void>(() => undefined);
    };
    const r = await runPagePass(await input({ url: `${server.url}/basic.html`, checks: [pureCheck], onContext: hangingTrace, timeouts: { networkIdleMs: 1500, settleMs: 50, logReadMs: LOG_READ_MS, readMs: READ_MS, traceMs: READ_MS } }));
    expect(r.warnings).toEqual(['the trace could not be saved: no answer within 2 s']);
    expect(r.page.trace).toBeUndefined();
    expect(r.findings.map((f) => f.evidence.trace)).toEqual([undefined]);
    expect(r.findings.map((f) => f.message)).toEqual(['from data it already held']);
  }, TEST_MS);
});
