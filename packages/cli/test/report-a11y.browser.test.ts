import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Browser, type Page } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { writeReportFixture } from './report-fixture';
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
