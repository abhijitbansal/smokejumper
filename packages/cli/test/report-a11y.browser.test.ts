import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { a11y } from '@smokejumper/checks';
import { createLinkStatusCache, runPagePass, type CheckPlugin, type CheckSession } from '@smokejumper/core';
import { request as pwRequest, type APIRequestContext, type Browser, type Page } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { BUGGY_PAGE, latestRun, runCli, tempProject } from './helpers';
import { writeReportFixture } from './report-fixture';
import { makeTempDir } from '../../../test/helpers/tmp';

const PHONE_HEIGHT = 667;
const TABS = ['overview', 'findings', 'routes', 'performance', 'network', 'anomalies', 'review'] as const;

describe('rendered HTML report', () => {
  let browser: Browser;
  let site: TestServer;
  let reportServer: TestServer;
  let fixtureServer: TestServer;
  let api: APIRequestContext;
  beforeAll(async () => {
    browser = await connectBrowser();
    api = await pwRequest.newContext();
    site = await startServer({ routes: { '/buggy': respond.html(BUGGY_PAGE) } });
    fixtureServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-fixture-')) });
  });
  afterAll(async () => {
    await api.dispose();
    await browser.close();
    await site.close();
    await reportServer?.close();
    await fixtureServer?.close();
  });

  async function openFixture(width: number, colorScheme: 'light' | 'dark' = 'light', hash = ''): Promise<{ page: Page; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width, height: PHONE_HEIGHT }, colorScheme });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${fixtureServer.url}/report.html${hash}`);
    return { page, close: () => context.close() };
  }

  it('has no serious or critical accessibility violations at 375 and 1440', async () => {
    const cwd = await tempProject();
    const r = await runCli(['crawl', `${site.url}/buggy`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(1);
    const run = await latestRun(cwd);
    expect(run.report.findings.length).toBeGreaterThan(0);
    reportServer = await startServer({ dir: run.dir });
    for (const width of [375, 1440]) {
      const pass = await runPagePass({
        browser, route: '/report', url: `${reportServer.url}/report.html`, width, checks: [a11y], devServer: false,
        links: createLinkStatusCache(api), excludes: [], runDir: await makeTempDir('sj-rep-'), key: `report@${width}`,
        timeouts: { networkIdleMs: 2000, settleMs: 100 }, onContext: blockNonLoopback,
      });
      const bad = pass.findings.filter((f) => f.severity === 'critical' || f.severity === 'high');
      expect(bad.map((f) => `${f.target}: ${f.message}`), `width ${width}`).toEqual([]);
      expect(pass.warnings).toEqual([]);
    }
  });

  /** What the page was when the checks collected: the scheme it matched, its address hash and the tab sections it showed. */
  interface Seen { dark: boolean; hash: string; open: string[] }

  /**
   * A check that only records the state of the page when the checks collected, so a test can tell that the scheme and
   * the tab it asked for were in force while axe ran (it reports nothing, so it never gates). Axe sees only the
   * panel that is shown, so each tab is its own visit.
   */
  function pageProbe(): { check: CheckPlugin; seen: Seen[] } {
    const seen: Seen[] = [];
    const session: CheckSession = {
      setup: async () => {},
      collect: async (page) => {
        seen.push(await page.evaluate(() => ({
          dark: window.matchMedia('(prefers-color-scheme: dark)').matches,
          hash: location.hash,
          open: [...document.querySelectorAll('section.tab')].filter((s) => !(s as HTMLElement).hidden).map((s) => s.id),
        })));
      },
      evaluate: async () => [],
    };
    return { check: { id: 'vitals', listener: false, create: () => session }, seen };
  }

  it.each([
    ['light', 375], ['light', 1440], ['dark', 375], ['dark', 1440],
  ] as const)('every tab of the report has no serious or critical accessibility violations, %s at %i', async (scheme, width) => {
    for (const tab of TABS) {
      const probe = pageProbe();
      const pass = await runPagePass({
        browser, route: '/report', url: `${fixtureServer.url}/report.html#${tab}`, width, checks: [probe.check, a11y], devServer: false,
        links: createLinkStatusCache(api), excludes: [], runDir: await makeTempDir('sj-rep-'), key: `rich@${scheme}@${width}@${tab}`,
        timeouts: { networkIdleMs: 2000, settleMs: 100 },
        onContext: async (context) => {
          await blockNonLoopback(context);
          context.on('page', (p) => void p.emulateMedia({ colorScheme: scheme }));
        },
      });
      // the oracle for the axe assertions below: the page was in the scheme and on the tab this case names when the checks ran
      expect(probe.seen, `${scheme} ${width} ${tab}: the page when the checks collected`).toEqual([{ dark: scheme === 'dark', hash: `#${tab}`, open: [tab] }]);
      const bad = pass.findings.filter((f) => f.severity === 'critical' || f.severity === 'high');
      expect(bad.map((f) => `${f.target}: ${f.message}`), `${scheme} ${width} ${tab}`).toEqual([]);
      expect(pass.warnings).toEqual([]);
    }
  });

  it('the fixture report has no horizontal document scroll at 375 px', async () => {
    const { page, close } = await openFixture(375);
    try {
      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    } finally {
      await close();
    }
  });

  it('the wide findings table scrolls inside its own container at 375 px', async () => {
    const { page, close } = await openFixture(375, 'light', '#findings');
    try {
      const region = page.getByRole('region', { name: 'Findings table' });
      const sizes = await region.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(sizes.scroll).toBeGreaterThan(sizes.client);
      expect(await region.getAttribute('tabindex')).toBe('0');
    } finally {
      await close();
    }
  });

  it('the first gating finding is visible without scrolling at 375 px', async () => {
    const { page, close } = await openFixture(375);
    try {
      // a real report sorts gating first, then by severity, so the critical a11y finding is the first card
      const card = page.locator('.card').first();
      expect(await card.textContent()).toContain('image-alt');
      const box = await card.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(PHONE_HEIGHT);
    } finally {
      await close();
    }
  });

  it('follows prefers-color-scheme: a dark page background in dark mode, a light one otherwise', async () => {
    const brightness = async (scheme: 'light' | 'dark'): Promise<number> => {
      const { page, close } = await openFixture(375, scheme);
      try {
        return await page.evaluate(() => {
          const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!.map(Number);
          return (r! + g! + b!) / 3;
        });
      } finally {
        await close();
      }
    };
    expect(await brightness('light')).toBeGreaterThan(200);
    expect(await brightness('dark')).toBeLessThan(60);
  });
});
