/** The counts of a card in a browser: other elements of one page apart from other pages. The oracle is what a reader sees. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Locator, Page } from 'playwright';
import type { Finding, Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { finding, report } from '../../report/test/helpers';
import { manyMembers } from '../../report/test/members-shared';
import { writeReportFixture } from './report-fixture';

const FIRST = 'c00000000001';
/** One problem: three elements on /a, one on /b, two on /c, each `.row-<n>` with its own words. */
const ROUTES = ['/a', '/a', '/a', '/b', '/c', '/c'];

function countsFixture(): Report {
  const findings: Finding[] = [
    ...manyMembers(ROUTES.length, (i) => ({ route: ROUTES[i]!, url: `http://localhost:3100${ROUTES[i]!}` })),
    // two groups that read the same, so one fix card stands for both
    ...['/c', '/d'].map((route, i) => finding({ id: `stand${i + 1}`, groupKey: `stand${i + 1}`, route, url: `http://localhost:3100${route}`, selector: '.same', evidence: {} })),
  ];
  const pages = findings.map((f) => ({
    route: f.route, url: f.url, viewport: 375, kind: 'page' as const, status: 200, durationMs: 100, metrics: { lcpMs: 100, cls: 0, inpMs: null, ttfbMs: 5 },
  }));
  return report(findings, { pages });
}

describe('the counts of a card in a browser', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-counts-'), countsFixture(), {}) });
  });

  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  async function open(hash: string): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${server.url}/report.html${hash}`);
    return { page, errors, close: () => context.close() };
  }

  const card = (page: Page): Locator => page.locator(`#findings article[data-finding="${FIRST}"]`);
  const folds = (page: Page): Promise<string[]> => card(page).locator('details.also > summary:visible').allInnerTexts();
  const hereFold = (page: Page): Locator => card(page).locator('details.also[data-here]:visible');
  const what = (page: Page): Promise<string> => card(page).locator('[data-field="why"]:visible').innerText();

  it('says the elements and the pages of the page on screen, as the route filter moves', async () => {
    const { page, errors, close } = await open('#findings');
    try {
      expect(await folds(page)).toEqual(['and 2 more elements on this page', 'Also on 2 other pages']);
      await page.locator('#f-route').selectOption('/c');
      expect(await folds(page)).toEqual(['and 1 more element on this page', 'Also on 2 other pages']);
      await card(page).locator('details.also:not([data-here]) > summary').click();
      expect(await card(page).locator('details.also:not([data-here]) a:visible').allInnerTexts()).toEqual(['/a', '/b']);
      await page.locator('#f-route').selectOption('/b');
      expect(await folds(page)).toEqual(['Also on 2 other pages']);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('a fix card of two groups opens its list and goes to the card of the second', async () => {
    const { page, errors, close } = await open('#overview');
    try {
      const fix = page.locator('#overview [data-fix="stand1"]');
      await fix.locator('summary', { hasText: 'stands for 2 problems' }).click();
      await fix.locator('a', { hasText: 'Problem 2 on /d' }).click();
      await page.locator('#findings article[data-finding="stand2"]').waitFor({ state: 'visible' });
      // every card is on the tab, so what says the link is right is the address it went to: the second card's own
      expect(new URL(page.url()).hash).toBe('#finding-stand2');
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('shows another element of the same page without setting a route filter', async () => {
    const { page, errors, close } = await open('#findings');
    try {
      await hereFold(page).locator('summary').click();
      await hereFold(page).locator('a', { hasText: '.row-2' }).click();
      expect(await what(page)).toBe('What was seen Text is clipped on /p002');
      expect(await hereFold(page).locator('a:visible').allInnerTexts()).toEqual(['.row-1', '.row-3']);
      expect(await page.locator('#f-route').inputValue()).toBe('');
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});
