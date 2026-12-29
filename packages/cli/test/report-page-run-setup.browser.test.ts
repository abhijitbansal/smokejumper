import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { THEME } from '@smokejumper/report';
import { writeReportFixture } from './report-fixture';
import { finding } from '../../report/test/helpers';
import { exampleReport, fullReport, gitOf, hostileReport, setupReport, v03Report, withFindings } from '../../report/test/run-setup-fixture';
import { rgbOf } from './report-page-shared';

/** "How this run was set up", the block of the Overview under the fix list (v0.4): in a browser. */
describe('How this run was set up, in a browser', () => {
  const WIDTHS = [320, 390, 1280] as const;
  let browser: Browser;
  const servers = new Map<string, TestServer>();
  const mixed = [finding({ id: 'must1', gating: true }), finding({ id: 'gone1', status: 'suppressed', gating: false, route: '/admin' })];
  const reports: Record<string, Report> = {
    example: withFindings(exampleReport(), mixed),
    full: fullReport(),
    hostile: hostileReport(),
    v03: v03Report(),
    noneListed: setupReport({ git: gitOf({ files: [], moreFiles: 25, changedFiles: 25 }) }),
  };
  beforeAll(async () => {
    browser = await connectBrowser();
    for (const [name, report] of Object.entries(reports)) servers.set(name, await startServer({ dir: await writeReportFixture(await makeTempDir(`sj-rep-setup-${name}-`), report, {}) }));
  });
  afterAll(async () => {
    await browser.close();
    for (const server of servers.values()) await server.close();
  });

  async function open(name: string, width: number, options: { javaScriptEnabled?: boolean; mode?: 'day' | 'night'; hash?: string } = {}): Promise<Page> {
    const { mode, javaScriptEnabled, hash = '' } = options;
    const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: 'light', ...(javaScriptEnabled === undefined ? {} : { javaScriptEnabled }) });
    await blockNonLoopback(context);
    if (mode !== undefined) await context.addInitScript((m) => { try { localStorage.setItem('sj-report-mode', m); } catch { /* storage refused */ } }, mode);
    const page = await context.newPage();
    await page.goto(`${servers.get(name)!.url}/report.html${hash}`);
    // the block is in the closed Run details; an address that names a place opens what it needs by itself
    if (hash === '') await page.locator('#overview [data-part="details"] > summary').click();
    return page;
  }
  const BLOCK = '#overview [data-part="run-setup"]';
  const FOLD = 'details#run-setup';
  const SUMMARY = `${FOLD} > summary`;
  const isOpen = (page: Page): Promise<boolean> => page.locator(FOLD).evaluate((el) => (el as HTMLDetailsElement).open);
  const sideways = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  /** Elements under `selector` whose right edge is past the page's. */
  const outside = (page: Page, selector: string): Promise<number> =>
    page.locator(selector).evaluate((root) => [...root.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 1).length);

  it.each(WIDTHS)('shows its facts with the expander closed, and does not scroll sideways, at %i px', async (width) => {
    const page = await open('example', width);
    try {
      expect(await isOpen(page)).toBe(false);
      for (const name of ['config-file', 'mode', 'widths', 'ignored', 'changed', 'commit', 'base-url', 'tool']) {
        expect(await page.locator(`${BLOCK} [data-fact="${name}"] dd`).isVisible(), name).toBe(true);
      }
      expect(await page.locator(`${FOLD} .rs-settings`).first().isVisible()).toBe(false); // control: the settings wait in the expander
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      expect(await outside(page, BLOCK)).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  // `code` breaks anywhere so that a long key or path fits; the flag to type must not come apart. The widths are chosen to hit the wrap
  it.each(['v03', 'hostile', 'example'])('never breaks the flag of the command to type over two lines, in the %s report', async (name) => {
    const page = await open(name, 320);
    try {
      const lines: number[] = [];
      for (let width = 320; width <= 480; width += 8) {
        await page.setViewportSize({ width, height: 844 });
        lines.push(await page.locator(`${BLOCK} .rs-change`).evaluate((p) => {
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.textContent!.indexOf('--print-config');
            if (at < 0) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + '--print-config'.length);
            return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
          }
          return 0;
        }));
        expect(await sideways(page), `${width} px`).toBeLessThanOrEqual(0);
      }
      expect(new Set(lines)).toEqual(new Set([1]));
    } finally {
      await page.context().close();
    }
  });

  // the line has one child, so it must not be held in the column of the status words
  it.each(WIDTHS)('writes the line of files that are counted and not named across the whole list, on one line, at %i px', async (width) => {
    const page = await open('noneListed', width);
    try {
      await page.locator(SUMMARY).click();
      const widthOf = (selector: string): Promise<number> => page.locator(`${FOLD} ${selector}`).evaluate((el) => Math.round(el.getBoundingClientRect().width));
      const list = await widthOf('.rs-files');
      expect(list).toBeGreaterThan(200); // control: the list is laid out
      const more = await page.locator(`${FOLD} [data-part="run-setup-more"]`).evaluate((li) => {
        const range = document.createRange();
        range.selectNodeContents(li);
        return { box: Math.round(li.getBoundingClientRect().width), lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size };
      });
      expect(more).toEqual({ box: list, lines: 1 });
    } finally {
      await page.context().close();
    }
  });

  it('stands under the fix list and above the counts by kind', async () => {
    const page = await open('example', 390);
    try {
      const top = (selector: string): Promise<number> => page.locator(selector).evaluate((el) => el.getBoundingClientRect().top);
      expect(await top(BLOCK)).toBeGreaterThan(await top('#overview [data-part="fix-list"]'));
      expect(await top(BLOCK)).toBeLessThan(await top('#overview [data-part="by-kind"]'));
    } finally {
      await page.context().close();
    }
  });

  it.each(WIDTHS)('does not scroll sideways when open with every list full, at %i px', async (width) => {
    const page = await open('full', width);
    try {
      await page.locator(SUMMARY).click();
      expect(await isOpen(page)).toBe(true);
      expect(await page.locator(`${FOLD} .rs-settings > li`).count()).toBe(200); // control: every setting is on the page
      expect(await page.locator(`${FOLD} .rs-files li[data-status]`).count()).toBe(30);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      expect(await outside(page, FOLD)).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  it.each(WIDTHS)('does not scroll sideways when open with markup in every field, and shows it as text, at %i px', async (width) => {
    const page = await open('hostile', width);
    try {
      await page.locator(SUMMARY).click();
      expect(await page.locator(`${FOLD} .rs-body`).innerText()).toContain('<img src=x onerror=alert(1)>'); // control: the text is there, as text
      expect(await page.locator(`${BLOCK} img`).count()).toBe(0);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    } finally {
      await page.context().close();
    }
  });

  it('lines key, state and value up in three columns at 1280 px', async () => {
    const page = await open('example', 1280);
    try {
      await page.locator(SUMMARY).click();
      const lefts = (selector: string): Promise<number[]> => page.locator(`${FOLD} ${selector}`).evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
      for (const selector of ['.rs-settings > li > .rs-key', '.rs-settings > li > .rs-tag', '.rs-settings > li > .rs-val']) {
        const xs = await lefts(selector);
        expect(xs.length, selector).toBeGreaterThan(10); // control: the changed and the default rows are both counted
        expect(new Set(xs).size, selector).toBe(1);
      }
      const [key, tag, val] = await Promise.all(['.rs-key', '.rs-tag', '.rs-val'].map(async (s) => (await lefts(`.rs-settings > li ${s}`))[0]!));
      expect(key).toBeLessThan(tag!);
      expect(tag).toBeLessThan(val!);
    } finally {
      await page.context().close();
    }
  });

  it('tells each setting by a word, and uses no Must fix or Failed colour for any of them, open', async () => {
    const page = await open('full', 1280);
    try {
      await page.locator(SUMMARY).click();
      const words = await page.locator(`${FOLD} .rs-settings > li`).evaluateAll((rows) => rows.map((row) => `${row.getAttribute('data-state')}:${row.querySelector('.rs-tag')?.textContent}`));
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
      for (let presses = 0; presses < 40 && !(await focused()); presses++) await page.keyboard.press('Tab');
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
      expect(await page.locator(`${FOLD} .rs-body`).isVisible()).toBe(false);
      await page.locator(SUMMARY).click();
      expect(await page.locator(`${FOLD} .rs-body`).isVisible()).toBe(true);
      expect(await page.locator(`${FOLD} .rs-files`).innerText()).toContain('src/cart.ts');
    } finally {
      await page.context().close();
    }
  });

  it('is open in print, from its second copy', async () => {
    const page = await open('example', 1280);
    try {
      await page.emulateMedia({ media: 'print' });
      expect(await page.locator(FOLD).isVisible()).toBe(false);
      const printed = page.locator('[data-part="run-setup-print"]');
      expect(await printed.isVisible()).toBe(true);
      const text = await printed.innerText();
      for (const wanted of ['src/cart.ts', 'notes/todo.md', 'viewports', 'crawl.maxPages', '--max-pages', 'SMOKEJUMPER_HEADERS']) expect(text, wanted).toContain(wanted);
      expect(text).not.toContain('perf.heavyPageKb'); // a default: counted, not written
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
      expect(await page.locator(`${BLOCK} [data-fact="tool"] dt`).evaluate((el) => getComputedStyle(el).color)).toBe(rgbOf(tokens.muted));
      expect(await page.locator(`${FOLD} .rs-body`).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(rgbOf(tokens.surface));
    } finally {
      await page.context().close();
    }
  });

  it('opens the Overview and the expander for the address #run-setup, on load', async () => {
    const page = await open('example', 390, { hash: '#run-setup' });
    try {
      expect(await isOpen(page)).toBe(true);
      expect(await page.locator('#overview').isVisible()).toBe(true);
      expect(await page.locator('#findings').isVisible()).toBe(false); // control: one tab shows at a time
    } finally {
      await page.context().close();
    }
  });

  it('opens them when the address changes to #run-setup on another tab', async () => {
    const page = await open('example', 390, { hash: '#findings' });
    try {
      expect(await page.locator('#overview').isVisible()).toBe(false);
      await page.evaluate(() => { location.hash = '#run-setup'; });
      await page.locator('#overview').waitFor({ state: 'visible' });
      expect(await isOpen(page)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  it('shows the ignored cards from the link of its ignored fact', async () => {
    const page = await open('example', 390);
    try {
      expect(await page.locator('[data-finding="gone1"]').isVisible()).toBe(false);
      await page.locator(`${BLOCK} [data-fact="ignored"] a`).click();
      await page.locator('[data-finding="gone1"]').waitFor({ state: 'visible' });
      expect(await page.locator('#findings').isVisible()).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  it('shows a report of 0.3 with what it holds, and says that it holds no config', async () => {
    const page = await open('v03', 390);
    try {
      expect(await page.locator(`${BLOCK} [data-fact="config-file"] dd`).innerText()).toBe('Not recorded in this report');
      await page.locator(SUMMARY).click();
      expect(await page.locator(`${FOLD} [data-rs="config"]`).innerText()).toContain('no record');
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    } finally {
      await page.context().close();
    }
  });
});
