// The copy to send, moved alone to another folder and opened from disk with its policy in force (D416).
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Report } from '@smokejumper/core';
import { connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { finding, report } from '../../report/test/helpers';
import { writeReportFiles } from '../src/commands/shared';
import { DEFAULT_FOLDER } from './specs-folder-default';

const BOXED = 'screenshots/abc123def456-aaaaaaaa@375.png';
const SHOT = 'screenshots/products@375.png';
const LOG = 'requests/products@375.json';
const PHONE = 390;

function sample(): Report {
  const problem = finding({ evidence: { screenshot: SHOT, requestLog: LOG, pictures: [{ path: BOXED, viewport: 375, box: true }] } });
  return report([problem]);
}

async function put(dir: string, rel: string, content: Buffer | string): Promise<void> {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), content);
}

/** A run folder with real pictures, and its copy alone in another folder. */
async function copyAlone(browser: Browser): Promise<{ run: string; alone: string }> {
  const painter = await browser.newPage({ viewport: { width: 320, height: 200 } });
  await painter.setContent('<body style="margin:0;background:#c33"><h1 style="font:24px sans-serif">Products</h1></body>');
  const picture = await painter.screenshot();
  await painter.close();
  const run = await makeTempDir('sj-copy-run-');
  await put(run, BOXED, picture);
  await put(run, SHOT, picture);
  await put(run, LOG, '[{"url":"http://localhost:3100/api/products","status":200,"method":"GET"}]');
  await writeReportFiles(run, sample(), {}, DEFAULT_FOLDER, undefined, 'pat.tester');
  const alone = join(await makeTempDir('sj-copy-alone-'), 'sent.html');
  await copyFile(join(run, `smokejumper-pat-tester-${sample().run.id}.html`), alone);
  return { run, alone };
}

interface Opened {
  page: Page;
  /** every request that is not the file itself or a `data:` or `blob:` address */
  requests: string[];
  errors: string[];
  close(): Promise<void>;
}

describe('the copy to send, alone in a folder', () => {
  let browser: Browser;
  let files: { run: string; alone: string };
  beforeAll(async () => {
    browser = await connectBrowser();
    files = await copyAlone(browser);
  });
  afterAll(async () => {
    await browser.close();
  });

  async function open(options: { script?: boolean; hash?: string } = {}): Promise<Opened> {
    const context = await browser.newContext({ viewport: { width: PHONE, height: 844 }, javaScriptEnabled: options.script !== false, acceptDownloads: true });
    // the copy is opened from disk, which `blockNonLoopback` would refuse: every network address is aborted, loopback too
    await context.route(/^(?:https?|wss?):/, (route) => route.abort('blockedbyclient'));
    const page = await context.newPage();
    const requests: string[] = [];
    const errors: string[] = [];
    const url = pathToFileURL(files.alone).href;
    page.on('request', (request) => {
      const asked = request.url();
      if (asked !== url && !asked.startsWith('data:') && !asked.startsWith('blob:')) requests.push(asked);
    });
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${url}${options.hash ?? ''}`);
    return { page, requests, errors, close: () => context.close() };
  }

  /** Opens every fold, shows each tab and looks at each picture; resolves to the natural widths. */
  async function seeEveryPicture(page: Page): Promise<number[]> {
    const tabs = await page.locator('section.tab').evaluateAll((sections) => sections.map((s) => s.id));
    const widths: number[] = [];
    for (const id of tabs) {
      await page.evaluate((hash) => (location.hash = hash), id);
      await page.locator(`#${id}`).waitFor({ state: 'visible' });
      await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
      const pictures = page.locator(`#${id} img[data-sc-img]`);
      for (let i = 0; i < (await pictures.count()); i++) {
        const picture = pictures.nth(i);
        await picture.scrollIntoViewIfNeeded();
        await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
        widths.push(await picture.evaluate((img: HTMLImageElement) => img.naturalWidth));
      }
    }
    return widths;
  }

  const viewer = (page: Page) => page.locator('dialog#sc-view');
  const logControl = (page: Page) => page.locator(`#findings a[data-sc="${LOG}"]`).first();
  const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  it('shows every picture, asks for nothing and says nothing in the console', async () => {
    const { page, requests, errors, close } = await open();
    try {
      const widths = await seeEveryPicture(page);

      expect(widths.length).toBeGreaterThan(0);
      expect(widths.every((w) => w === 320)).toBe(true);
      expect(requests).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('opens a request log as readable text, and saves what the copy holds: the log as the masked JSON of the file, in its own layout', async () => {
    const { page, requests, errors, close } = await open({ hash: '#findings' });
    try {
      await logControl(page).click();

      await viewer(page).waitFor({ state: 'visible' });
      await expect.poll(() => page.locator('#sc-text').textContent()).toContain('"url": "http://localhost:3100/api/products"');
      expect(await page.locator('#sc-title').textContent()).toBe(LOG);
      const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#sc-save').click()]);
      expect(download.suggestedFilename()).toBe('products@375.json');
      const saved = join(await makeTempDir('sj-copy-saved-'), 'saved.json');
      await download.saveAs(saved);
      // the copy masks a log when it adds it (S4) and prints it in the layout it had (U6): a compact log with nothing to mask is saved
      // compact, as it is on disk; the viewer indents it for the eye when it shows it
      const onDisk = (await readFile(join(files.run, LOG))).toString('utf8');
      expect((await readFile(saved)).toString('utf8')).toBe(onDisk);
      expect(requests).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('opens a picture inside the page', async () => {
    const { page, errors, close } = await open({ hash: '#findings' });
    try {
      await page.locator(`#findings a[data-sc="${BOXED}"]`).first().click();

      await viewer(page).waitFor({ state: 'visible' });
      await expect.poll(() => page.locator('#sc-picture').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('works by keyboard: Enter opens, Escape closes and the focus is back where it was', async () => {
    const { page, close } = await open({ hash: '#findings' });
    try {
      const control = logControl(page);
      await control.focus();
      await page.keyboard.press('Enter');
      await viewer(page).waitFor({ state: 'visible' });

      await page.keyboard.press('Escape');

      await viewer(page).waitFor({ state: 'hidden' });
      expect(await control.evaluate((a) => a === document.activeElement)).toBe(true);
    } finally {
      await close();
    }
  });

  it('at 390 px nothing scrolls sideways, in Night mode too, and the viewer is in the colours of the page', async () => {
    const { page, close } = await open({ hash: '#findings' });
    try {
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      await page.locator('[data-part="mode-toggle"]').click();
      await logControl(page).click();
      await viewer(page).waitFor({ state: 'visible' });
      await expect.poll(() => page.locator('#sc-text').textContent()).toContain('api/products');

      const colours = await page.evaluate(() => ({
        dialog: getComputedStyle(document.querySelector('#sc-view')!).backgroundColor,
        text: getComputedStyle(document.querySelector('#sc-text')!).color,
        page: getComputedStyle(document.body).backgroundColor,
        ink: getComputedStyle(document.body).color,
      }));
      const box = (await viewer(page).boundingBox())!;

      // Save and Close stay together on one line
      const [save, shut] = await Promise.all([page.locator('#sc-save').boundingBox(), page.locator('#sc-close').boundingBox()]);
      expect(shut!.y).toBe(save!.y);
      expect(colours.dialog).toBe(colours.page);
      expect(colours.text).toBe(colours.ink);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    } finally {
      await close();
    }
  });

  it('report.html, which names the file to send, does not scroll sideways at 390 px for the longest user name', async () => {
    const run = await makeTempDir('sj-copy-long-');
    await writeReportFiles(run, sample(), {}, DEFAULT_FOLDER, undefined, 'w'.repeat(63));
    const context = await browser.newContext({ viewport: { width: PHONE, height: 844 } });
    try {
      await context.route(/^(?:https?|wss?):/, (route) => route.abort('blockedbyclient'));
      const page = await context.newPage();
      await page.goto(pathToFileURL(join(run, 'report.html')).href);

      expect(await page.locator('[data-part="send"]').textContent()).toContain('w'.repeat(63)); // control: the long name is there
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    } finally {
      await context.close();
    }
  });

  it('without a script shows no broken picture and no dead link, and says why in one sentence', async () => {
    const { page, requests, close } = await open({ script: false });
    try {
      expect(await page.locator('.sc-note .sc-nojs').isVisible()).toBe(true);
      expect(await page.locator('img[data-sc-img]:visible').count()).toBe(0);
      expect(await page.locator('a[href^="screenshots/"], a[href^="requests/"], img[src^="screenshots/"]').count()).toBe(0);
      expect(requests).toEqual([]);
    } finally {
      await close();
    }
  });
});
