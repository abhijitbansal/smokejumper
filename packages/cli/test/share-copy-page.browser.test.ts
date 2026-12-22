// What the page draws for a filtered card and for a comparison must work in the copy too, alone in a folder and opened from disk (D414 to D416).
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Report } from '@smokejumper/core';
import { connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { busyRun, calmRun, compareOf, historyOf } from '../../report/test/compare-fixture';
import { ID_B, membersReport } from '../../report/test/members-shared';
import { writeReportFiles } from '../src/commands/shared';
import { DEFAULT_FOLDER } from './specs-folder-default';

/** The pictures differ in width, so a picture of the wrong page is seen. */
const WIDTH = { a: 320, b: 200 } as const;

describe('the page inside the copy to send', () => {
  let browser: Browser;
  let alone: string;

  beforeAll(async () => {
    browser = await connectBrowser();
    const run = await makeTempDir('sj-copy-page-');
    const report: Report = membersReport();
    for (const finding of report.findings) {
      const { evidence } = finding;
      const painter = await browser.newPage({ viewport: { width: finding.route === '/a' ? WIDTH.a : WIDTH.b, height: 100 } });
      const picture = await painter.screenshot();
      await painter.close();
      const files: Array<[string, Buffer | string]> = [[evidence.screenshot!, picture], [evidence.pictures![0]!.path, picture], [evidence.requestLog!, `[{"url":"http://localhost:3100/api${finding.route}","status":500,"method":"GET"}]`]];
      for (const [rel, content] of files) {
        await mkdir(dirname(join(run, rel)), { recursive: true });
        await writeFile(join(run, rel), content);
      }
    }
    await writeReportFiles(run, report, {}, DEFAULT_FOLDER, { compare: compareOf([busyRun(4), calmRun(3)], { history: historyOf(4) }) }, null);
    const copy = (await readdir(run)).find((name) => name.startsWith('smokejumper-') && name.endsWith('.html'))!;
    alone = join(await makeTempDir('sj-copy-page-alone-'), 'sent.html');
    await copyFile(join(run, copy), alone);
  });
  afterAll(() => browser.close());

  async function open(hash: string): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route(/^(?:https?|wss?):/, (route) => route.abort('blockedbyclient'));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${pathToFileURL(alone).href}${hash}`);
    return { page, errors, close: () => context.close() };
  }

  it('shows the picture and opens the log of the page that was filtered to', async () => {
    const { page, errors, close } = await open('#findings?route=%2Fb');
    try {
      await page.locator(`[data-of="${ID_B}"] details.shot > summary`).first().click();
      const shown = page.locator(`[data-of="${ID_B}"] img:visible`).first();
      await shown.scrollIntoViewIfNeeded();
      await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(WIDTH.b);
      await page.locator('#findings a[data-sc="requests/b.json"]:visible').first().click();
      const viewer = page.locator('dialog#sc-view');
      await viewer.waitFor({ state: 'visible' });
      await expect.poll(() => viewer.textContent()).toContain('/api/b');
      expect(await page.locator('#findings a[data-sc="requests/a.json"]:visible').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('draws the charts of the Compare tab under the policy of the copy', async () => {
    const { page, errors, close } = await open('#compare');
    try {
      await page.waitForFunction(() => Number(document.querySelector('canvas[data-chart="problems"]')?.getAttribute('data-drawn') ?? 0) >= 1);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});
