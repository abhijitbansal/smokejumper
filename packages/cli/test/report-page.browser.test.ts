import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { passReport, writeReportFixture } from './report-fixture';

const INK = 'rgb(31, 51, 80)';
const WHITE = 'rgb(255, 255, 255)';
const CRITICAL_RED = 'rgb(179, 38, 30)';
const WIDE = 1440;
const RIGHT_MARGIN_MAX = 60;

describe('the shell of report.html in a browser', () => {
  let browser: Browser;
  let failServer: TestServer;
  let passServer: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    failServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-fail-')) });
    passServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-pass-'), passReport()) });
  });
  afterAll(async () => {
    await browser.close();
    await failServer?.close();
    await passServer?.close();
  });

  async function open(server: TestServer, width: number, options: { javaScriptEnabled?: boolean } = {}): Promise<{ page: Page; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light', ...options });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html`);
    return { page, close: () => context.close() };
  }

  async function box(page: Page, selector: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const found = await page.locator(selector).first().boundingBox();
    if (found === null) throw new Error(`${selector} has no box`);
    return found;
  }

  it('at 1440 the header puts the verdict box at the right of the run facts', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      const verdict = await box(page, '.verdict');
      const specimen = await box(page, '.specimen');
      const tabs = await box(page, 'nav.tabs');
      expect(verdict.x).toBeGreaterThanOrEqual(specimen.x + specimen.width);
      const rightGap = WIDE - (verdict.x + verdict.width);
      expect(rightGap).toBeGreaterThanOrEqual(0);
      expect(rightGap).toBeLessThanOrEqual(RIGHT_MARGIN_MAX);
      expect(verdict.y + verdict.height).toBeLessThanOrEqual(tabs.y);
      expect(specimen.y + specimen.height).toBeLessThanOrEqual(tabs.y);
    } finally {
      await close();
    }
  });

  it('the page is ink on white, and only the failing verdict is red', async () => {
    const colours = async (server: TestServer) => {
      const { page, close } = await open(server, WIDE);
      try {
        return await page.evaluate(() => ({
          body: getComputedStyle(document.body).color,
          ground: getComputedStyle(document.body).backgroundColor,
          verdict: getComputedStyle(document.querySelector('.verdict')!).borderTopColor,
        }));
      } finally {
        await close();
      }
    };
    const fail = await colours(failServer);
    expect(fail).toEqual({ body: INK, ground: WHITE, verdict: CRITICAL_RED });
    // control: the same page without a gating finding has an outlined ink verdict, so the red above is the verdict and not a default
    const pass = await colours(passServer);
    expect(pass).toEqual({ body: INK, ground: WHITE, verdict: INK });
  });

  it('nothing has a rounded corner or a shadow', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      const seen = await page.evaluate(() => {
        const all = [...document.querySelectorAll('*')];
        const offenders = all.filter((el) => {
          const s = getComputedStyle(el);
          return s.borderTopLeftRadius !== '0px' || s.boxShadow !== 'none';
        });
        return { total: all.length, offenders: offenders.map((el) => el.tagName.toLowerCase() + (el.className ? `.${String(el.className)}` : '')) };
      });
      expect(seen.total).toBeGreaterThan(50);
      expect(seen.offenders).toEqual([]);
    } finally {
      await close();
    }
  });

  it('panel headings are uppercase', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      expect(await page.locator('.tab section h2').first().evaluate((el) => getComputedStyle(el).textTransform)).toBe('uppercase');
    } finally {
      await close();
    }
  });

  it('with scripts off every section is visible and the tab links are an index', async () => {
    const { page, close } = await open(failServer, WIDE, { javaScriptEnabled: false });
    try {
      const sections = page.locator('section.tab');
      expect(await sections.count()).toBe(7);
      for (let i = 0; i < 7; i++) {
        const height = (await sections.nth(i).boundingBox())?.height ?? 0;
        expect(height, `section ${i}`).toBeGreaterThan(0);
      }
      await page.getByRole('link', { name: /^Routes/ }).click();
      expect(new URL(page.url()).hash).toBe('#routes');
    } finally {
      await close();
    }
  });
});
