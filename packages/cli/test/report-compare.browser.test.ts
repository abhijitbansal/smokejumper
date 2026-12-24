import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { ReportExtras } from '@smokejumper/report';
import { writeReportFixture } from './report-fixture';
import { referenceReport } from './reference-fixture';
import { busyRun, calmRun, compareOf, historyOf, pageReport, problem, runId, trend } from '../../report/test/compare-fixture';
import { coverageOf, EXAMPLE } from '../../report/test/coverage-fixture';

/**
 * The Compare tab, its history and the trends of report.html in a browser (v0.4, design section 4). These tests were written
 * without a browser run: the sandbox that wrote them may not start one. The lead runs them. What they hold is the choice of one
 * comparison out of several, the page without its script, the keyboard, print and sideways scroll.
 */
describe('the Compare tab of report.html in a browser', () => {
  const WIDTHS = [320, 390, 1280] as const;
  let browser: Browser;
  const servers = new Map<string, TestServer>();

  /** Three comparisons: the first (the choice when none is named) has 2 new findings, the second 3 (a second sample), the third none. */
  const extras = (selected: string | null = null): ReportExtras => ({
    compare: compareOf(
      [
        busyRun(3),
        busyRun(2, { fresh: { rows: [problem(9), problem(8), problem(7)], total: 3 } }),
        calmRun(1),
      ],
      { selected, history: historyOf(5), trends: [trend(1), trend(2, { state: 'faster', current: 900, values: [1500, 1500, 1500, 900] })], trendsTotal: 2 },
    ),
    previous: { ref: runId(3), startedAt: '2026-12-03T10:00:00.000Z', how: 'group', compared: 3, worseTotal: 0, worse: [], newPages: 0, gonePages: 0 },
  });

  beforeAll(async () => {
    browser = await connectBrowser();
    servers.set('three', await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-cmp-three-'), pageReport(), extras()) }));
    servers.set('named', await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-cmp-named-'), pageReport(), extras(runId(2))) }));
    servers.set('none', await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-cmp-none-'), pageReport(), {}) }));
  });
  afterAll(async () => {
    await browser.close();
    for (const server of servers.values()) await server.close();
  });

  async function open(name: string, width: number, options: { javaScriptEnabled?: boolean; hash?: string; height?: number; mode?: 'day' | 'night' } = {}): Promise<Page> {
    const { height = 844, hash = '#compare', javaScriptEnabled, mode } = options;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', ...(javaScriptEnabled === undefined ? {} : { javaScriptEnabled }) });
    await blockNonLoopback(context);
    if (mode !== undefined) await context.addInitScript((m) => { try { localStorage.setItem('sj-report-mode', m); } catch { /* storage refused */ } }, mode);
    const page = await context.newPage();
    await page.goto(`${servers.get(name)!.url}/report.html${hash}`);
    return page;
  }
  const close = (page: Page): Promise<void> => page.context().close();
  const RUNS = 'section.cmp-run';
  const SELECT = '#cmp-run';
  /** The references of the comparisons that are on screen now. */
  const shown = (page: Page): Promise<string[]> => page.locator(RUNS).evaluateAll((runs) => runs.filter((r) => (r as HTMLElement).offsetHeight > 0).map((r) => r.getAttribute('data-compare-run') ?? ''));
  const sideways = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  /** What the tab says: its two words, and its name for a screen reader after them. */
  const compareTabText = async (page: Page): Promise<string> => {
    const tab = page.getByRole('tab', { name: /^Compare/ });
    return `${await tab.innerText()} | ${await tab.getAttribute('aria-label')}`;
  };

  it('shows the first comparison and the picker when the script runs, and the count of its new problems on the tab', async () => {
    const page = await open('three', 1280);
    try {
      expect(await page.locator(SELECT).isVisible()).toBe(true);
      expect(await page.locator(`label[for="cmp-run"]`).innerText()).toBe('Compare with');
      expect(await shown(page)).toEqual([runId(3)]);
      expect(await page.locator(`${SELECT} option`).count()).toBe(3);
      expect(await compareTabText(page)).toContain('2 new findings');
    } finally {
      await close(page);
    }
  });

  it('starts at the run that `selected` names (control: the first run is the start without one)', async () => {
    const page = await open('named', 1280);
    try {
      expect(await page.locator(SELECT).inputValue()).toBe(runId(2));
      expect(await shown(page)).toEqual([runId(2)]);
      expect(await compareTabText(page)).toContain('3 new findings');
    } finally {
      await close(page);
    }
  });

  it('shows only the chosen comparison when the choice changes, and moves the count of the tab with it', async () => {
    const page = await open('three', 1280);
    try {
      await page.locator(SELECT).selectOption(runId(1));
      expect(await shown(page)).toEqual([runId(1)]);
      expect(await compareTabText(page)).toContain('0 new findings');
      await page.locator(SELECT).selectOption(runId(2));
      expect(await shown(page)).toEqual([runId(2)]);
      expect(await compareTabText(page)).toContain('3 new findings');
    } finally {
      await close(page);
    }
  });

  it('does not touch the address, the filters of Findings or the tab when the choice changes', async () => {
    const page = await open('three', 1280, { hash: '#findings?q=content' });
    try {
      const filterBefore = await page.locator('#q').inputValue();
      expect(filterBefore).toBe('content'); // control: the address set the filter
      await page.getByRole('tab', { name: /^Compare/ }).click();
      await page.locator('#compare').waitFor({ state: 'visible' }); // the tab changes on `hashchange`, after the click returns
      const hashBefore = await page.evaluate(() => location.hash);
      await page.locator(SELECT).selectOption(runId(2));
      expect(await page.evaluate(() => location.hash)).toBe(hashBefore);
      await page.getByRole('tab', { name: /^Findings/ }).click();
      await page.locator('#findings').waitFor({ state: 'visible' });
      expect(await page.locator('#q').inputValue()).toBe('content');
    } finally {
      await close(page);
    }
  });

  it('is reached with the keyboard: Tab reaches the select, the ring shows, and a changed choice shows the other comparison', async () => {
    const page = await open('three', 1280);
    try {
      // Tab from the top of the page; the select is in the reach of the keyboard when some Tab stops on it (no key whose effect depends on the platform)
      const MOST_STOPS = 60;
      let reached = false;
      for (let stop = 0; stop < MOST_STOPS && !reached; stop++) {
        await page.keyboard.press('Tab');
        reached = await page.evaluate(() => document.activeElement?.id === 'cmp-run');
      }
      expect(reached, 'Tab never stopped on the select').toBe(true);
      // the focus ring is the one of the page: an outline that is drawn
      expect(await page.locator(SELECT).evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
      expect(await shown(page)).toEqual([runId(3)]); // control: the first comparison before the change
      await page.locator(SELECT).selectOption(runId(2));
      expect(await page.locator(SELECT).inputValue()).toBe(runId(2));
      expect(await shown(page)).toEqual([runId(2)]);
    } finally {
      await close(page);
    }
  });

  it('shows every comparison one under another, each under its heading, and no picker, when scripts are off', async () => {
    const page = await open('three', 1280, { javaScriptEnabled: false });
    try {
      expect(await page.locator(SELECT).isVisible()).toBe(false);
      expect(await shown(page)).toEqual([runId(3), runId(2), runId(1)]);
      const headings = await page.locator(`${RUNS} > h2`).allInnerTexts();
      expect(headings).toEqual([runId(3), runId(2), runId(1)].map((id) => `Compared with ${id}`));
      const tops = await page.locator(RUNS).evaluateAll((runs) => runs.map((r) => r.getBoundingClientRect().top));
      expect([...tops].sort((a, b) => a - b)).toEqual(tops); // in the order of the page: one under another
      expect(new Set(tops).size).toBe(3);
    } finally {
      await close(page);
    }
  });

  it('prints the chosen comparison once, without the picker', async () => {
    const page = await open('three', 1280);
    try {
      await page.locator(SELECT).selectOption(runId(2));
      await page.emulateMedia({ media: 'print' });
      expect(await shown(page)).toEqual([runId(2)]);
      expect(await page.locator(SELECT).isVisible()).toBe(false);
      expect(await page.locator('.cmp-pick').isVisible()).toBe(false);
      // control: every tab is on paper, and this tab's heading is there
      expect(await page.locator('#compare').isVisible()).toBe(true);
      expect(await page.locator('#t-compare').isVisible()).toBe(true);
    } finally {
      await close(page);
    }
  });

  it('prints the history under the comparison, with its table and its line', async () => {
    const page = await open('three', 1280);
    try {
      await page.emulateMedia({ media: 'print' });
      expect(await page.locator('[data-part="cmp-history"] table').isVisible()).toBe(true);
      expect(await page.locator('[data-part="cmp-history"] svg.spark').isVisible()).toBe(true);
    } finally {
      await close(page);
    }
  });

  it.each(WIDTHS)('does not scroll the page sideways at %i px, with the script and without it', async (width) => {
    for (const javaScriptEnabled of [true, false]) {
      const page = await open('three', width, { javaScriptEnabled });
      try {
        expect(await sideways(page), `script ${javaScriptEnabled}`).toBeLessThanOrEqual(0);
        expect(await page.locator('[data-part="cmp-history"]').isVisible()).toBe(true); // control: the widest part is on the page
      } finally {
        await close(page);
      }
    }
  });

  it.each(WIDTHS)('keeps the history table inside its own scroll box at %i px', async (width) => {
    const page = await open('three', width);
    try {
      const box = await page.locator('[data-part="cmp-history"] .scroll').evaluate((el) => ({ right: el.getBoundingClientRect().right, view: document.documentElement.clientWidth }));
      expect(box.right).toBeLessThanOrEqual(box.view + 0.5);
    } finally {
      await close(page);
    }
  });

  it.each(['day', 'night'] as const)('draws a new problem with its level mark and a fixed one without it, in %s', async (mode) => {
    const page = await open('three', 390, { mode });
    try {
      expect(await page.locator('[data-cmp-row="fresh"] [data-level] svg').first().isVisible()).toBe(true);
      expect(await page.locator('[data-cmp-row="fixed"] [data-level]').count()).toBe(0);
      expect(await page.locator('[data-cmp-row="fixed"] .cmp-state').first().innerText()).toBe('Fixed');
    } finally {
      await close(page);
    }
  });

  it.each([390, 1280] as const)('puts the state word, the level and the title of a row on one baseline at %i px', async (width) => {
    const page = await open('three', width);
    try {
      // the baseline of the first text in an element: the bottom of its text box less the descent of its font
      const baselines = await page.locator('[data-cmp-row="fresh"]').first().evaluate((row) => {
        const canvas = document.createElement('canvas').getContext('2d')!;
        const baselineOf = (el: Element): number => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent!.trim() === '' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
          const text = walker.nextNode()!;
          const range = document.createRange();
          range.selectNodeContents(text);
          const style = getComputedStyle(text.parentElement!);
          canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return range.getBoundingClientRect().bottom - canvas.measureText('x').fontBoundingBoxDescent;
        };
        const parts = ['.cmp-state', '[data-level]', '.cmp-text'].map((selector) => row.querySelector(selector)!);
        // on a phone the title may wrap to a line of its own: only parts that start on the first line share its baseline
        const firstLine = parts[0]!.getBoundingClientRect();
        return parts.filter((part) => part.getBoundingClientRect().top < firstLine.bottom).map(baselineOf);
      });
      expect(baselines.length).toBeGreaterThanOrEqual(width === 1280 ? 3 : 2);
      for (const b of baselines) expect(Math.abs(b - baselines[0]!), `baselines ${baselines.join(', ')}`).toBeLessThanOrEqual(1);
    } finally {
      await close(page);
    }
  });

  it('goes from a new problem to its card on Findings', async () => {
    const page = await open('three', 1280);
    try {
      await page.locator('[data-cmp-row="fresh"] a').first().click();
      // the tab changes on `hashchange`, which comes after the click returns: wait for the panel, never a fixed time
      await page.locator('#findings').waitFor({ state: 'visible' });
      await page.locator('#finding-abc123def456').waitFor({ state: 'visible' });
      expect(await page.evaluate(() => location.hash)).toBe('#finding-abc123def456');
    } finally {
      await close(page);
    }
  });

  it.each([['none', 320], ['none', 390], ['three', 320], ['three', 390]] as const)('breaks a command at a space, never inside a word (%s, %i px)', async (name, width) => {
    const page = await open(name, width);
    try {
      const split = await page.locator('[data-part="cmp-command"] code').evaluateAll((codes) => codes.map((code) => {
        const text = code.firstChild as Text;
        // a run id may break after one of its hyphens, as any text does: copied, it is still whole
        return (text.data.match(/[^\s-]+/g) ?? []).filter((word) => {
          const at = text.data.indexOf(word);
          const range = document.createRange();
          range.setStart(text, at);
          range.setEnd(text, at + word.length);
          return range.getClientRects().length > 1; // a word on two lines was broken inside
        });
      }));
      expect(split.flat()).toEqual([]);
      expect(split.length).toBeGreaterThan(0); // control: there is a command to look at
    } finally {
      await close(page);
    }
  });

  it('says why there is no comparison, and names the command, when the report has none', async () => {
    const page = await open('none', 390);
    try {
      expect(await page.locator('[data-part="cmp-none"]').isVisible()).toBe(true);
      expect(await page.locator('[data-part="cmp-command"] code').first().innerText()).toBe('smokejumper compare --with <run>');
      expect(await page.locator(SELECT).count()).toBe(0);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    } finally {
      await close(page);
    }
  });
});

describe('the trends and the faster pages on the Performance tab in a browser', () => {
  let browser: Browser;
  let server: TestServer;
  const extras: ReportExtras = {
    compare: compareOf([busyRun(3)], { history: historyOf(5), trends: [trend(1, { state: 'steady', values: [1500, 1500, 1500, 1500], current: 1500 }), trend(2)], trendsTotal: 2 }),
    previous: { ref: runId(3), startedAt: '2026-12-03T10:00:00.000Z', how: 'group', compared: 3, worseTotal: 0, worse: [], newPages: 0, gonePages: 0 },
  };
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-cmp-perf-'), pageReport(), extras) });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  async function open(width: number): Promise<Page> {
    const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html#performance`);
    return page;
  }

  it.each([320, 390, 1280] as const)('lists the pages out of line first, draws each line and does not scroll sideways at %i px', async (width) => {
    const page = await open(width);
    try {
      const states = await page.locator('[data-part="perf-trends"] li[data-trend]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-state')));
      expect(states).toEqual(['slower', 'steady']);
      expect(await page.locator('[data-part="perf-trends"] svg.spark').count()).toBe(2);
      expect(await page.locator('[data-part="perf-trends"] .tr-state').first().innerText()).toBe('Slower');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    } finally {
      await page.context().close();
    }
  });

  it('puts the faster pages under the slower ones of the previous run', async () => {
    const page = await open(1280);
    try {
      const previous = await page.locator('[data-part="perf-previous"]').boundingBox();
      const faster = await page.locator('[data-part="perf-faster"]').boundingBox();
      expect(previous).not.toBeNull();
      expect(faster).not.toBeNull();
      expect(faster!.y).toBeGreaterThan(previous!.y);
      // a row of the faster pages is a `li` with `data-faster-page` (the rows of the Compare tab carry `data-cmp-row`, these do not)
      const rows = page.locator('[data-part="perf-faster"] ul.slowlist > li[data-faster-page]');
      expect(await rows.count()).toBe(1);
      expect(await rows.first().getAttribute('data-faster-page')).toBe('/shop/route-7@375');
      expect(await rows.first().innerText()).toContain('/shop/route-7');
    } finally {
      await page.context().close();
    }
  });
});

/** A comparison that checked less (D419): the two links to it, paper, and a narrow screen with texts that have no space to break at. */
describe('what was checked less, in a browser', () => {
  const unbroken = `https://example.test/${'a'.repeat(160)}`;
  const coverage = coverageOf(EXAMPLE, {
    specs: [{ id: 'cart', route: unbroken, change: 'changed', more: 0, lines: [{ sign: '-', part: 'step', flow: 'checkout', text: unbroken }] }],
    specsTotal: 1,
  });
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    const covered = calmRun(3, { coverage, config: { total: 1, rows: [{ key: 'exclude', then: '0 entries', now: '1 entry', added: [unbroken], removed: [] }] } });
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-cmp-less-'), pageReport(), { compare: compareOf([covered]) }) });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  async function open(width: number, hash = '', height = 700): Promise<Page> {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html${hash}`);
    return page;
  }

  it('opens the Compare tab from the line beside the verdict', async () => {
    const page = await open(1280);
    try {
      await page.locator('[data-part="cov-line"] a').click();
      await page.locator('[data-part="cmp-warn"]').waitFor(); // the script opens the tab on the address change, after the click
      expect(await page.locator('#compare').isVisible()).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  it('stays on the Compare tab and brings the changes into view from the link of the marked block', async () => {
    const page = await open(1280, '#compare', 260); // short, so the changes start below the fold
    const heading = page.locator('[data-part="cmp-coverage"] h3');
    // on screen and not under anything: the element at the middle of the heading is the heading
    const painted = (): Promise<boolean> => heading.evaluate((h) => {
      const box = h.getBoundingClientRect();
      return document.elementFromPoint(box.left + 5, box.top + box.height / 2) === h;
    });
    try {
      await page.evaluate(() => window.scrollTo(0, 0));
      expect(await painted()).toBe(false); // control: not on screen before the click
      await page.locator('[data-part="cmp-warn"] a').click();
      await expect.poll(painted).toBe(true);
      expect(await page.locator('#compare').isVisible()).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  it.each([320, 375])('has no sideways scroll at %i px, on the Overview or the Compare tab', async (width) => {
    const page = await open(width);
    const sideways = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    try {
      expect(await sideways()).toBe(0);
      await page.locator('[data-part="cov-line"] a').click();
      await page.locator('.cmp-spec li').waitFor();
      expect(await sideways()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  it('prints the marked block, the changes and the lines of each spec', async () => {
    const page = await open(1280, '#compare');
    try {
      await page.emulateMedia({ media: 'print' });
      for (const part of ['[data-part="cmp-warn"]', '[data-part="cmp-coverage"]', '.cmp-spec li']) expect(await page.locator(part).isVisible()).toBe(true);
    } finally {
      await page.context().close();
    }
  });
});

/** The strip of the eight tabs at 1280 px, with the counts of the reference reports and a Compare tab on each. */
describe('the strip of the tabs at 1280 px in a browser', () => {
  const NAMES = ['buggy-shop', 'buggy-shop-pass', 'catch-all'] as const;
  let browser: Browser;
  const servers = new Map<string, TestServer>();
  beforeAll(async () => {
    browser = await connectBrowser();
    for (const name of NAMES) {
      const { report, extras } = referenceReport(name);
      const withCompare: ReportExtras = { ...extras, compare: compareOf([busyRun(3), calmRun(1)], { history: historyOf(5) }) };
      servers.set(name, await startServer({ dir: await writeReportFixture(await makeTempDir(`sj-rep-strip-${name}-`), report, withCompare) }));
    }
  });
  afterAll(async () => {
    await browser.close();
    for (const server of servers.values()) await server.close();
  });

  it.each(NAMES)('holds all eight tabs without a scroll, the last one fully in view (%s)', async (name) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    try {
      await page.goto(`${servers.get(name)!.url}/report.html`);
      const strip = await page.locator('nav.tabs ul').evaluate((ul) => {
        const last = ul.querySelector('li:last-child a')!.getBoundingClientRect();
        const box = ul.closest('.tabs-strip')!.getBoundingClientRect();
        return { tabs: ul.querySelectorAll('a').length, lastRight: last.right, boxRight: box.right, scrollable: ul.scrollWidth > ul.clientWidth };
      });
      expect(strip.tabs).toBe(8);
      expect(strip.lastRight).toBeLessThanOrEqual(strip.boxRight);
      expect(await page.locator('nav.tabs a[href="#review"]').evaluate((a) => a.getBoundingClientRect().width)).toBeGreaterThan(0);
      expect(await page.evaluate(() => document.querySelector('nav.tabs')!.classList.contains('more'))).toBe(false);
    } finally {
      await context.close();
    }
  });
});
