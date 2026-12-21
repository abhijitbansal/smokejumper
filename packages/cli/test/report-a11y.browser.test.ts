import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Browser, type Page } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { sheetReport, writeReportFixture } from './report-fixture';
import { makeTempDir } from '../../../test/helpers/tmp';

const PHONE_HEIGHT = 667;

describe('rendered HTML report', () => {
  let browser: Browser;
  let fixtureServer: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    fixtureServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-fixture-')) });
  });
  afterAll(async () => {
    await browser.close();
    await fixtureServer?.close();
  });

  async function openFixture(width: number, colorScheme: 'light' | 'dark' = 'light', hash = ''): Promise<{ page: Page; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width, height: PHONE_HEIGHT }, colorScheme });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${fixtureServer.url}/report.html${hash}`);
    return { page, close: () => context.close() };
  }

  it('the fixture report has no horizontal document scroll at 375 px', async () => {
    const { page, close } = await openFixture(375);
    try {
      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    } finally {
      await close();
    }
  });

  // The Findings tab is cards, not a table (D320): a card wraps its long selector and URL, so nothing scrolls sideways.
  it('the findings cards fit the screen at 375 px: no card and no page scrolls sideways', async () => {
    const { page, close } = await openFixture(375, 'light', '#findings');
    try {
      const cards = page.locator('#findings [data-finding]');
      expect(await cards.count()).toBeGreaterThan(0); // control: the tab has cards to measure
      const wide = await cards.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.id));
      expect(wide).toEqual([]);
      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    } finally {
      await close();
    }
  });

  // the longest a row gets: a route and an endpoint with no place to break
  it('the table of what the scan flagged is on screen and the page does not scroll sideways at 375 px', async () => {
    const long = 'notifications-unread-counts-grouped-by-channel-and-account-'.repeat(3);
    const items = [
      { id: 'F1', kind: 'endpoint-new', route: `/${long}`, viewport: 375, endpoint: `GET /api/${long}`, message: `GET /api/${long} is new (the compare run did not call it)` },
    ];
    const report = { ...sheetReport(), analysisStats: { computedAt: '2026-12-21T10:00:00.000Z', passes: 3, flags: 1, items, comparedWith: `pr-42/${long}` } };
    const server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-scan-'), report) });
    const context = await browser.newContext({ viewport: { width: 375, height: PHONE_HEIGHT } });
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      await page.goto(`${server.url}/report.html#anomalies`);
      const row = page.locator('#anomalies [data-part="scan-item"]');
      expect(await row.isVisible()).toBe(true); // control: the row is drawn, so the width below is of a page that holds it
      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    } finally {
      await context.close();
      await server.close();
    }
  });

  // Day is the default whatever the computer prefers (owner, 2026-12-20); Night is the reader's own choice, kept in localStorage
  it('is a light page by default on a light and on a dark computer, and a dark page once Night is chosen', async () => {
    const brightness = async (scheme: 'light' | 'dark', storedMode?: 'night'): Promise<number> => {
      const context = await browser.newContext({ viewport: { width: 375, height: PHONE_HEIGHT }, colorScheme: scheme });
      await blockNonLoopback(context);
      if (storedMode !== undefined) await context.addInitScript((m) => { localStorage.setItem('sj-report-mode', m); }, storedMode);
      try {
        const page = await context.newPage();
        await page.goto(`${fixtureServer.url}/report.html`);
        return await page.evaluate(() => {
          const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!.map(Number);
          return (r! + g! + b!) / 3;
        });
      } finally {
        await context.close();
      }
    };
    expect(await brightness('light')).toBeGreaterThan(200);
    expect(await brightness('dark')).toBeGreaterThan(200);
    expect(await brightness('light', 'night')).toBeLessThan(60);
  });
});
