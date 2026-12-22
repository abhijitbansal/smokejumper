/** The folds of the Network tab in a real browser (D407): a phone, the keyboard, and no script. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { NetworkCall, ReportExtras } from '@smokejumper/report';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { sheetReport, writeReportFixture } from './report-fixture';

const PHONE = { width: 390, height: 844 };
const LONG_PATH = `/api/catalogue/items?page=2&sort=price&filter=in-stock&fields=${'name,'.repeat(20)}id`;

const LONG_ROUTE = '/checkout/confirmation';
const call = (over: Partial<NetworkCall>): NetworkCall => ({ method: 'GET', path: LONG_PATH, resourceType: 'fetch', ms: 240, transferBytes: 2048, ...over });
const extras: ReportExtras = {
  network: {
    pages: [{
      route: LONG_ROUTE, viewport: 375, requestLog: 'requests/products@375.json', requests: 12, transferBytes: 40_960,
      failedCount: 2, failed: [call({ status: 500 }), call({ method: 'POST', failure: 'net::ERR_CONNECTION_REFUSED' })],
      cancelledCount: 1, cancelled: [call({ status: 200, failure: 'net::ERR_ABORTED' })], slowest: [], thirdParty: { requests: 0, transferBytes: 0, share: 0 },
    }],
    notAnalyzed: [],
  },
};

describe('the folds of the Network tab', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-network-'), sheetReport(), extras) });
  });
  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  async function open(javaScriptEnabled = true): Promise<{ page: Page; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: PHONE, javaScriptEnabled });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html#network`);
    return { page, close: () => context.close() };
  }

  it('open by keyboard with the script off, and the tables scroll in their own box while the page does not', async () => {
    const { page, close } = await open(false);
    try {
      for (const part of ['net-failed', 'net-cancelled']) {
        const fold = page.locator(`#network details[data-part="${part}"]`);
        // control: closed, the table is not drawn
        expect(await fold.locator('table').isVisible()).toBe(false);
        await fold.locator('summary').focus();
        await page.keyboard.press('Enter');
        expect(await fold.locator('table').isVisible()).toBe(true);
      }
      const boxes = await page.locator('#network details .scroll').evaluateAll((els) => els.map((el) => ({ scrolls: el.scrollWidth > el.clientWidth, right: Math.round(el.getBoundingClientRect().right) })));
      expect(boxes).toHaveLength(2);
      expect(boxes.every((b) => b.scrolls && b.right <= PHONE.width)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    } finally {
      await close();
    }
  });

  it('keep the route of a cancelled request on one line, not broken inside a word, on a phone', async () => {
    const { page, close } = await open();
    try {
      await page.locator('#network details[data-part="net-cancelled"] summary').click();
      const lines = await page.locator('#network details[data-part="net-cancelled"] tbody tr td:first-child code').first().evaluate((code) => ({ text: code.textContent, boxes: code.getClientRects().length }));
      expect(lines).toEqual({ text: LONG_ROUTE, boxes: 1 });
    } finally {
      await close();
    }
  });

  it('give the address and the reason a width a reader can read, on a phone, in the script page too', async () => {
    const { page, close } = await open();
    try {
      await page.locator('#network details[data-part="net-failed"] summary').click();
      const widths = await page.locator('#network details[data-part="net-failed"] tbody tr').first().evaluate((row) => ({
        address: (row.querySelector('.net-addr') as HTMLElement).clientWidth,
        reason: (row.querySelector('.net-why') as HTMLElement).clientWidth,
      }));
      expect(widths.address).toBeGreaterThanOrEqual(180);
      expect(widths.reason).toBeGreaterThanOrEqual(270);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    } finally {
      await close();
    }
  });
});
