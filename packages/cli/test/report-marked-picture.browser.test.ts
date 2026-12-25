/** The box round the fault of an AI finding (D545), as a browser draws it: on the page of the run and in the copy to send. */
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { PageResult } from '@smokejumper/core';
import { connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { report } from '../../report/test/helpers';
import { writeReportFiles } from '../src/commands/shared';
import { DEFAULT_FOLDER } from './specs-folder-default';

const WHOLE = 'screenshots/shop@375-full.png';
/** A green area far down a tall white picture. */
const SPOT = { x: 60, y: 3300, width: 120, height: 40 };
const SIZE = { width: 375, height: 4000 };

describe('the picture with the box', () => {
  let browser: Browser;
  const files = { report: '', copy: '' };

  beforeAll(async () => {
    browser = await connectBrowser();
    const run = await makeTempDir('sj-marked-');
    const painter = await browser.newPage({ viewport: SIZE });
    await painter.setContent(`<body style="margin:0;background:#fff"><div style="position:absolute;background:#0f0;left:${SPOT.x}px;top:${SPOT.y}px;width:${SPOT.width}px;height:${SPOT.height}px"></div></body>`);
    const picture = await painter.screenshot();
    await painter.close();
    await mkdir(join(run, 'screenshots'));
    await writeFile(join(run, WHOLE), picture);
    const page = { route: '/shop', url: 'http://localhost:3100/shop', viewport: 375, kind: 'page', status: 200, durationMs: 1, metrics: {}, screenshotFull: WHOLE } as PageResult;
    const finding = { route: '/shop', category: 'visual', severity: 'high', confidence: 'high', title: 'T', detail: 'D', evidence: 'E', at: 'Buy', place: { picture: WHOLE, box: SPOT, size: SIZE } } as const;
    await writeReportFiles(run, report([], { pages: [page], review: { reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z', findings: [finding] } }), {}, DEFAULT_FOLDER, undefined, null);
    const copy = (await readdir(run)).find((name) => name.startsWith('smokejumper-') && name.endsWith('.html')) as string;
    files.report = join(run, 'report.html');
    files.copy = join(await makeTempDir('sj-marked-alone-'), 'sent.html');
    await copyFile(join(run, copy), files.copy);
  });
  afterAll(() => browser.close());

  /** The green pixels of what is on screen, as a box in px of the shown picture. */
  async function greenOf(page: Page): Promise<{ x: number; y: number; right: number; bottom: number }> {
    const shot = await page.locator('#review .marked').screenshot();
    return page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
      pen.drawImage(image, 0, 0);
      const { data } = pen.getImageData(0, 0, image.width, image.height);
      let [x, y, right, bottom] = [Infinity, Infinity, -1, -1];
      for (let i = 0; i < data.length; i += 4) {
        if ((data[i] as number) > 60 || (data[i + 1] as number) < 200 || (data[i + 2] as number) > 60) continue;
        const [across, down] = [(i / 4) % image.width, Math.floor(i / 4 / image.width)];
        [x, y, right, bottom] = [Math.min(x, across), Math.min(y, down), Math.max(right, across + 1), Math.max(bottom, down + 1)];
      }
      return { x, y, right, bottom };
    }, `data:image/png;base64,${shot.toString('base64')}`);
  }

  it.each([
    ['report', 1280, 'light'],
    ['report', 390, 'dark'],
    ['copy', 1280, 'light'],
    ['copy', 390, 'dark'],
  ] as const)('stands round the fault, with the picture loaded: %s at %i px, %s', async (file, width, colorScheme) => {
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme });
    await context.route(/^(?:https?|wss?):/, (route) => route.abort('blockedbyclient'));
    const page = await context.newPage();
    try {
      await page.goto(`${pathToFileURL(files[file]).href}#review`);
      const marked = page.locator('#review .marked');
      await marked.scrollIntoViewIfNeeded();
      await expect.poll(() => marked.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth), { timeout: 5000 }).toBe(SIZE.width);
      const green = await greenOf(page);
      const [outer, box] = await Promise.all([marked.boundingBox(), marked.locator('i').boundingBox()]);
      const at = { x: box!.x - outer!.x, y: box!.y - outer!.y, right: box!.x - outer!.x + box!.width, bottom: box!.y - outer!.y + box!.height };
      // the box holds the fault, and stands no more than its line and its gap away from it
      for (const [gap, side] of [[green.x - at.x, 'left'], [green.y - at.y, 'top'], [at.right - green.right, 'right'], [at.bottom - green.bottom, 'bottom']] as const) {
        expect(gap, side).toBeGreaterThanOrEqual(2);
        expect(gap, side).toBeLessThanOrEqual(8);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    } finally {
      await context.close();
    }
  });
});
