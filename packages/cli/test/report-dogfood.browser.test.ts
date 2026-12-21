import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { a11y, consoleCheck } from '@smokejumper/checks';
import { createLinkStatusCache, runPagePass, type CheckPlugin, type CheckSession } from '@smokejumper/core';
import { request as pwRequest, type APIRequestContext, type Browser } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { BUGGY_PAGE, latestRun, runCli, tempProject } from './helpers';
import { writeReportFixture } from './report-fixture';

/** The eight tabs, in order; each is also the id of its section. (The renderer's `TAB_IDS` is not exported by the package.) */
const TABS = ['overview', 'findings', 'compare', 'routes', 'performance', 'network', 'anomalies', 'review'] as const;

/** What the page was when the checks collected: whether it was in Night, its address hash and the tab sections it showed. */
interface Seen { night: boolean; hash: string; open: string[] }

/**
 * A check that only records the state of the page when the checks collected, so a test can tell that the scheme and the
 * tab it asked for were in force while the real checks ran (it reports nothing, so it never gates). Axe sees only the
 * panel that is shown, so each tab is its own visit.
 */
function pageProbe(): { check: CheckPlugin; seen: Seen[] } {
  const seen: Seen[] = [];
  const session: CheckSession = {
    setup: async () => {},
    collect: async (page) => {
      seen.push(await page.evaluate(() => ({
        night: document.documentElement.getAttribute('data-mode') === 'night',
        hash: location.hash,
        open: [...document.querySelectorAll('section.tab')].filter((s) => !(s as HTMLElement).hidden).map((s) => s.id),
      })));
    },
    evaluate: async () => [],
  };
  return { check: { id: 'vitals', listener: false, create: () => session }, seen };
}

describe("smokejumper's own report, held to smokejumper's own checks", () => {
  let browser: Browser;
  let api: APIRequestContext;
  let site: TestServer;
  let fixtureServer: TestServer;
  let crawlServer: TestServer | undefined;
  let fixtureDir: string;

  beforeAll(async () => {
    browser = await connectBrowser();
    api = await pwRequest.newContext();
    site = await startServer({ routes: { '/buggy': respond.html(BUGGY_PAGE) } });
    fixtureDir = await writeReportFixture(await makeTempDir('sj-dogfood-fixture-'));
    fixtureServer = await startServer({ dir: fixtureDir });
  });
  afterAll(async () => {
    await api.dispose();
    await browser.close();
    await site.close();
    await crawlServer?.close();
    await fixtureServer.close();
  });

  /**
   * Runs the a11y and console checks on one tab of the report at `baseUrl`, in `scheme` at `width`, and asserts what
   * the dogfood rule says: the page was in that scheme and on that tab, no finding gates, no finding is a console error
   * (gating or not: a CSP violation or a script error is one), and the pass has no warning.
   */
  async function expectCleanTab(baseUrl: string, scheme: 'light' | 'dark', width: number, tab: string): Promise<void> {
    const probe = pageProbe();
    const pass = await runPagePass({
      browser, route: '/report', url: `${baseUrl}/report.html#${tab}`, width, checks: [probe.check, a11y, consoleCheck], devServer: false,
      links: createLinkStatusCache(api), excludes: [], runDir: await makeTempDir('sj-dogfood-'), key: `report@${scheme}@${width}@${tab}`,
      timeouts: { networkIdleMs: 2000, settleMs: 100 },
      // the report is held to the strict rule: without the gate no accessibility violation could fail this test (D408)
      a11y: { gate: true },
      onContext: async (context) => {
        await blockNonLoopback(context);
        // the mode is the reader's stored choice; the computer is made to prefer dark in both cases, which the page ignores (Day is the default)
        await context.addInitScript((m) => { localStorage.setItem('sj-report-mode', m); }, scheme === 'dark' ? 'night' : 'day');
        context.on('page', (p) => void p.emulateMedia({ colorScheme: 'dark' }));
      },
    });
    const label = `${scheme} ${width} ${tab}`;
    // the oracle for the assertions below: the page was in the mode and on the tab this case names when the checks ran
    expect(probe.seen, `${label}: the page when the checks collected`).toEqual([{ night: scheme === 'dark', hash: `#${tab}`, open: [tab] }]);
    expect(pass.findings.filter((f) => f.gating).map((f) => `${f.checkId} ${f.target}: ${f.message}`), `${label}: gating findings`).toEqual([]);
    expect(pass.findings.filter((f) => f.checkId === 'console').map((f) => `${f.target}: ${f.message}`), `${label}: console errors`).toEqual([]);
    expect(pass.warnings, `${label}: warnings`).toEqual([]);
  }

  it.each([
    ['light', 375], ['light', 1440], ['dark', 375], ['dark', 1440],
  ] as const)("smokejumper's own checks find nothing gating on its report, %s at %i", async (scheme, width) => {
    for (const tab of TABS) await expectCleanTab(fixtureServer.url, scheme, width, tab);
  });

  it('the same holds for the report of a real crawl', async () => {
    // the gate on, so that the unlabelled input fails the crawl and the report under test is a failing one (D408)
    const cwd = await tempProject({ 'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: site.url, checks: { a11y: { gate: true } } })};\n` });
    const r = await runCli(['crawl', `${site.url}/buggy`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(1);
    const run = await latestRun(cwd);
    // control: the crawl found something, so the report under test is the report of a failing run
    expect(run.report.findings.length).toBeGreaterThan(0);
    crawlServer = await startServer({ dir: run.dir });
    for (const width of [375, 1440]) {
      for (const tab of ['overview', 'findings', 'routes', 'network']) await expectCleanTab(crawlServer.url, 'light', width, tab);
    }
  });

  describe('opened from disk', () => {
    it('the report works when opened from disk', async () => {
      const dir = await writeReportFixture(await makeTempDir('sj-dogfood-disk-'));
      // `blockNonLoopback` aborts a URL without a loopback host, `file:` included, so this context lets file: through itself
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await context.route('**/*', (route) => (route.request().url().startsWith('file:') ? route.fallback() : route.abort('blockedbyclient')));
      try {
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
        page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
        await page.goto(pathToFileURL(join(dir, 'report.html')).href);

        expect(await page.evaluate(() => location.protocol)).toBe('file:');
        // control: the script ran (only the script hides a section), so the next two assertions test a live page
        expect(await page.locator('#overview').isVisible()).toBe(true);
        expect(await page.locator('#routes').isHidden()).toBe(true);
        await page.getByRole('tab', { name: /^Routes/ }).click();
        expect(await page.locator('#routes').isVisible()).toBe(true);
        expect(await page.locator('#overview').isHidden()).toBe(true);

        const img = page.locator('#routes a.thumb img').first();
        await img.scrollIntoViewIfNeeded();
        await page.waitForFunction(() => {
          const first = document.querySelector<HTMLImageElement>('#routes a.thumb img');
          return first !== null && first.complete && first.naturalWidth > 0;
        });
        expect(await img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
});
