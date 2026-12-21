import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { THEME } from '@smokejumper/report';
import { writeReportFixture } from './report-fixture';
import { EXAMPLE_LINE, exampleConfig, exampleReport, fullReport, gitOf, hostileReport, setupReport, v03Report } from '../../report/test/run-setup-fixture';
import { rgbOf } from './report-page-shared';

/**
 * The Run setup under the masthead (v0.4, design section 3). These tests were written without a browser run: the reasoning about the
 * height is in `css.ts` (the line is 16 px high with 2 px of padding, 20 px, where the masthead's last row it replaces was about
 * 21 px under 721 px), and the fold tests above are what holds it, unchanged.
 */
describe('the Run setup of report.html in a browser', () => {
  const WIDTHS = [320, 390, 1280] as const;
  /** The height of the masthead row that the line replaced, 13 px x 1.3 and a 4 px gap, rounded up: the line may not be higher. */
  const LINE_BUDGET_PX = 21;
  let browser: Browser;
  const servers = new Map<string, TestServer>();
  const reports: Record<string, Report> = {
    example: exampleReport(),
    long: setupReport({ runName: 'r'.repeat(180), config: exampleConfig(), git: gitOf() }),
    full: fullReport(),
    hostile: hostileReport(),
    v03: v03Report(),
  };
  beforeAll(async () => {
    browser = await connectBrowser();
    for (const [name, report] of Object.entries(reports)) servers.set(name, await startServer({ dir: await writeReportFixture(await makeTempDir(`sj-rep-setup-${name}-`), report, {}) }));
  });
  afterAll(async () => {
    await browser.close();
    for (const server of servers.values()) await server.close();
  });

  async function open(name: string, width: number, options: { javaScriptEnabled?: boolean; mode?: 'day' | 'night'; height?: number } = {}): Promise<Page> {
    const { height = 844, mode, javaScriptEnabled } = options;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', ...(javaScriptEnabled === undefined ? {} : { javaScriptEnabled }) });
    await blockNonLoopback(context);
    if (mode !== undefined) await context.addInitScript((m) => { try { localStorage.setItem('sj-report-mode', m); } catch { /* storage refused */ } }, mode);
    const page = await context.newPage();
    await page.goto(`${servers.get(name)!.url}/report.html`);
    return page;
  }
  const FOLD = 'details[data-part="run-setup"]';
  const SUMMARY = `${FOLD} > summary`;
  /** The fold of defaults inside the screen fold: the print copy holds one too, and a strict locator may not match both. */
  const DEFAULTS_SUMMARY = `${FOLD} details.rs-defaults > summary`;
  const isOpen = (page: Page): Promise<boolean> => page.locator(FOLD).evaluate((el) => (el as HTMLDetailsElement).open);
  const sideways = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const heightOf = (page: Page, selector: string): Promise<number> => page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().height);

  it.each(WIDTHS)('is one line, no higher than the row it replaced, and closed, at %i px', async (width) => {
    const page = await open('long', width);
    try {
      expect(await isOpen(page)).toBe(false);
      expect(await heightOf(page, '.rs-line')).toBe(16); // one line of its own line-height; a second line would make it 32
      expect(await heightOf(page, SUMMARY)).toBeLessThanOrEqual(LINE_BUDGET_PX);
      expect(await heightOf(page, FOLD)).toBeLessThanOrEqual(LINE_BUDGET_PX); // closed: the body takes no room
      expect(await page.locator('.rs-line').evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
      // control: the text is longer than its box at every width, so the cut is what keeps it on one line
      expect(await page.locator('.rs-line').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    } finally {
      await page.context().close();
    }
  });

  it('is not cut when it fits, at 1280 px (control: the cut belongs to the width)', async () => {
    const page = await open('example', 1280);
    try {
      expect(await page.locator('.rs-line').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
      expect(await page.locator('.rs-line').innerText()).toBe(EXAMPLE_LINE);
    } finally {
      await page.context().close();
    }
  });

  it('holds the run reference and the command no longer in the masthead, which has no row for them', async () => {
    const page = await open('example', 390);
    try {
      expect(await page.locator('header').innerText()).not.toContain('Run reference');
      expect(await page.locator('header .specimen').count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  it.each(WIDTHS)('has the whole text in its title, also where the line is cut, at %i px', async (width) => {
    const page = await open('long', width);
    try {
      const title = await page.locator(SUMMARY).getAttribute('title');
      const line = await page.locator('.rs-line').textContent();
      expect(title).toBe(line);
      expect(title).toBe(`Run setup: 2 settings changed · 5aa3f21, 2 files not committed · smokejumper.config.mts · crawl ${'r'.repeat(180)}/shop-42`);
    } finally {
      await page.context().close();
    }
  });

  it.each(WIDTHS)('does not scroll sideways when open with every list full, at %i px', async (width) => {
    const page = await open('full', width);
    try {
      await page.locator(SUMMARY).click();
      await page.locator(DEFAULTS_SUMMARY).click();
      expect(await isOpen(page)).toBe(true);
      expect(await page.locator(`${FOLD} .rs-settings li`).count()).toBe(200); // control: every setting is on the page, the fold of defaults included
      expect(await page.locator(`${FOLD} .rs-files li[data-status]`).count()).toBe(30);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      const outside = await page.locator(FOLD).evaluate((fold) => [...fold.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1).length);
      expect(outside).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  it('lines key, state and value up in three columns at 1280 px, whatever the width of the state word', async () => {
    const page = await open('example', 1280);
    try {
      await page.locator(SUMMARY).click();
      await page.locator(DEFAULTS_SUMMARY).click();
      const lefts = (selector: string): Promise<number[]> => page.locator(`${FOLD} ${selector}`).evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
      for (const selector of ['.rs-settings .rs-key', '.rs-settings .rs-tag', '.rs-settings .rs-val']) {
        const xs = await lefts(selector);
        expect(xs.length, selector).toBeGreaterThan(10); // control: the changed and the default rows are both counted
        expect(new Set(xs).size, selector).toBe(1);
      }
      // the three columns are different columns
      const [key, tag, val] = await Promise.all(['.rs-key', '.rs-tag', '.rs-val'].map(async (s) => (await lefts(`.rs-settings li:first-child ${s}`))[0]!));
      expect(key).toBeLessThan(tag!);
      expect(tag).toBeLessThan(val!);
    } finally {
      await page.context().close();
    }
  });

  it.each(WIDTHS)('does not scroll sideways when open with markup in every field, at %i px', async (width) => {
    const page = await open('hostile', width);
    try {
      await page.locator(SUMMARY).click();
      await page.locator(DEFAULTS_SUMMARY).click();
      expect(await page.locator(`${FOLD} .rs-body`).innerText()).toContain('<img src=x onerror=alert(1)>'); // control: the text is there, as text
      expect(await page.locator(`${FOLD} img`).count()).toBe(0);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    } finally {
      await page.context().close();
    }
  });

  it('tells each setting by a word, and uses no Must fix or Failed colour for any of them, open', async () => {
    const page = await open('full', 1280);
    try {
      await page.locator(SUMMARY).click();
      await page.locator(DEFAULTS_SUMMARY).click();
      const words = await page.locator(`${FOLD} .rs-settings li`).evaluateAll((rows) => rows.map((row) => `${row.getAttribute('data-state')}:${row.querySelector('.rs-tag')?.textContent}`));
      expect(new Set(words)).toEqual(new Set(['default:default', 'changed:changed', 'set:set']));
      const colours = await page.locator(FOLD).evaluate((fold) => [...fold.querySelectorAll('*')].flatMap((el) => {
        const s = getComputedStyle(el);
        return [s.color, s.backgroundColor, s.borderTopColor, s.borderBottomColor, s.outlineColor];
      }));
      expect(colours.length).toBeGreaterThan(0); // control: the scan saw elements
      expect(colours).not.toContain(rgbOf(THEME.light.must));
      expect(colours).not.toContain(rgbOf(THEME.light.fail));
    } finally {
      await page.context().close();
    }
  });

  it('is reached with the keyboard, shows a focus ring there, and Enter and Space open and close it', async () => {
    const page = await open('example', 390);
    try {
      const focused = (): Promise<boolean> => page.evaluate(() => document.activeElement?.tagName === 'SUMMARY' && document.activeElement.parentElement?.id === 'run-setup');
      for (let presses = 0; presses < 4 && !(await focused()); presses++) await page.keyboard.press('Tab');
      expect(await focused()).toBe(true);
      const ring = await page.locator(SUMMARY).evaluate((el) => { const s = getComputedStyle(el); return [s.outlineStyle, s.outlineWidth, s.outlineColor]; });
      expect(ring).toEqual(['solid', '2px', rgbOf(THEME.light.focus)]);
      await page.keyboard.press('Enter');
      expect(await isOpen(page)).toBe(true);
      await page.keyboard.press('Space');
      expect(await isOpen(page)).toBe(false);
    } finally {
      await page.context().close();
    }
  });

  it('works with scripts off: it opens on a click and its body is on the page', async () => {
    const page = await open('example', 390, { javaScriptEnabled: false });
    try {
      expect(await page.locator('.rs-body').isVisible()).toBe(false);
      await page.locator(SUMMARY).click();
      expect(await page.locator('.rs-body').isVisible()).toBe(true);
      expect(await page.locator(`${FOLD} .rs-files`).innerText()).toContain('src/cart.ts');
      await page.keyboard.press('Tab'); // with no script the summary is the first control of the page
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('SUMMARY');
    } finally {
      await page.context().close();
    }
  });

  it('is open in print, from its second copy, and its closed fold of defaults is not', async () => {
    const page = await open('example', 1280);
    try {
      await page.emulateMedia({ media: 'print' });
      expect(await page.locator(FOLD).isVisible()).toBe(false);
      const printed = page.locator('[data-part="run-setup-print"]');
      expect(await printed.isVisible()).toBe(true);
      const text = await printed.innerText();
      for (const wanted of ['src/cart.ts', 'notes/todo.md', 'viewports', 'crawl.maxPages', '--max-pages', 'SMOKEJUMPER_HEADERS']) expect(text, wanted).toContain(wanted);
      expect(text).not.toContain('perf.heavyPageKb'); // a default: it waits in the closed fold, which a printed page leaves out
      await page.emulateMedia({ media: 'screen' });
      expect(await printed.isVisible()).toBe(false); // control: on screen the second copy is not shown
    } finally {
      await page.context().close();
    }
  });

  it.each([['day', THEME.light], ['night', THEME.dark]] as const)('takes its colours from the tokens in %s', async (mode, tokens) => {
    const page = await open('example', 1280, { mode });
    try {
      await page.locator(SUMMARY).click();
      expect(await page.locator('.rs-line').evaluate((el) => getComputedStyle(el).color)).toBe(rgbOf(tokens.muted));
      expect(await page.locator('.rs-body').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(rgbOf(tokens.surface));
    } finally {
      await page.context().close();
    }
  });

  it('is opened by the link of Run details, which moves to it and puts the focus on it', async () => {
    const page = await open('example', 390);
    try {
      expect(await isOpen(page)).toBe(false);
      const before = await page.evaluate(() => location.hash);
      await page.locator('[data-part="run-setup-link"] a').click();
      expect(await isOpen(page)).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('SUMMARY');
      expect(await page.evaluate(() => location.hash)).toBe(before); // the address did not change, so no filter was cleared
    } finally {
      await page.context().close();
    }
  });

  it('shows a report of 0.3 with the command, the run and its git facts only, and says that it holds no config', async () => {
    const page = await open('v03', 390);
    try {
      expect(await page.locator('.rs-line').innerText()).toBe('Run setup: 5aa3f21, 3 files not committed · crawl shop-42');
      await page.locator(SUMMARY).click();
      expect(await page.locator(`${FOLD} [data-rs="config"]`).innerText()).toContain('no record');
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    } finally {
      await page.context().close();
    }
  });
});
