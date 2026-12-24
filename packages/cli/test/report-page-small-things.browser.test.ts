/** The folded low findings of an AI review, in a browser: closed on screen, openable, and printed. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Report, ReviewFinding } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { report } from '../../report/test/helpers';
import { writeReportFixture } from './report-fixture';

const made = (title: string, severity: ReviewFinding['severity']): ReviewFinding =>
  ({ route: '/a', category: 'wording', severity, confidence: 'high', title, detail: `${title} detail`, evidence: 'screenshot' });

const reviewed = (): Report => report([], { review: { reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z', findings: [made('Leading', 'high'), made('Tiny', 'low')] } });

describe('the low findings of an AI review', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-small-'), reviewed(), {}) });
  });

  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  async function open(): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${server.url}/report.html#review`);
    return { page, errors, close: () => context.close() };
  }

  /** How many places of the Review tab show `text` to a reader. */
  const seen = (page: Page, text: string): Promise<number> => page.locator('#review').getByText(text, { exact: true }).filter({ visible: true }).count();

  it('are folded on screen, and their line opens them', async () => {
    const { page, errors, close } = await open();
    try {
      expect([await seen(page, 'Leading detail'), await seen(page, 'Tiny detail'), await seen(page, 'Small things (1)')]).toEqual([1, 0, 1]);
      const line = page.locator('#review summary', { hasText: 'Small things (1)' });
      await line.click();
      expect(await seen(page, 'Tiny detail')).toBe(1);
      await line.click();
      expect(await seen(page, 'Tiny detail')).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('are printed once, with the fold closed', async () => {
    const { page, close } = await open();
    try {
      await page.emulateMedia({ media: 'print' });
      expect([await seen(page, 'Leading detail'), await seen(page, 'Tiny detail'), await seen(page, 'Small things (1)')]).toEqual([1, 1, 1]);
    } finally {
      await close();
    }
  });
});
