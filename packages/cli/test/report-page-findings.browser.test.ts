import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { COPY, type ReportExtras } from '@smokejumper/report';
import { passReport, sheetExtras, sheetReport, writeReportFixture } from './report-fixture';
import { WIDE, catchAll, sortReport } from './report-page-shared';

describe('the shell of report.html in a browser', () => {
  let browser: Browser;

  let failServer: TestServer;

  /** The sort report: three findings of one list. */
  let sortServer: TestServer;

  /** The pattern-route report whose one finding has a URL to copy. */
  let urlServer: TestServer;

  let passServer: TestServer;

  /** The failing report with its findings in the opposite order, so report order is not level order. */
  let shuffledServer: TestServer;

  /** The failing report with one spec that an AI refresh last changed long before the run. */
  let staleSpecServer: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    failServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-fail-')) });
    const failing = sheetReport();
    shuffledServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-shuffled-'), { ...failing, findings: [...failing.findings].reverse() }) });
    sortServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-sort-'), sortReport()) });
    urlServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-url-'), catchAll) });
    passServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-pass-'), passReport()) });
    // one spec an AI last changed in 2020, a run that started in 2026: far past the 90 days, so the spec-refresh row is stale
    const staleExtras: ReportExtras = { ...sheetExtras(), specs: [{ route: '/shop/route-1', reviewed: { at: '2020-01-01' } }] };
    staleSpecServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-stale-spec-'), sheetReport(), staleExtras) });
  });

  afterAll(async () => {
    await browser.close();
    await failServer?.close();
    await sortServer?.close();
    await urlServer?.close();
    await passServer?.close();
    await shuffledServer?.close();
    await staleSpecServer?.close();
  });

  /** `mode` is the choice the reader stored on an earlier visit (the key is part of the page's contract, so a stored choice survives an upgrade). */
  async function open(server: TestServer, width: number, options: { javaScriptEnabled?: boolean; bypassCSP?: boolean; hash?: string; height?: number; colorScheme?: 'light' | 'dark'; permissions?: string[]; mode?: 'day' | 'night' } = {}): Promise<{ page: Page; close(): Promise<void> }> {
    const { hash = '', height = 900, mode, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', ...contextOptions });
    await blockNonLoopback(context);
    if (mode !== undefined) await context.addInitScript((m) => { try { localStorage.setItem('sj-report-mode', m); } catch { /* storage refused */ } }, mode);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html${hash}`);
    return { page, close: () => context.close() };
  }

  /** The ids of the tab sections the page shows: the oracle for "this tab is open". */
  const visibleTabs = (page: Page): Promise<string[]> =>
    page.evaluate(() => [...document.querySelectorAll('section.tab')].filter((s) => !(s as HTMLElement).hidden).map((s) => s.id));

  const tabLink = (page: Page, label: string) => page.getByRole('tab', { name: new RegExp(`^${label}`) });

  const activeTabId = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.id ?? '');

  async function box(page: Page, selector: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const found = await page.locator(selector).first().boundingBox();
    if (found === null) throw new Error(`${selector} has no box`);
    return found;
  }

  const colourOf = (page: Page, selector: string): Promise<string> => page.locator(selector).first().evaluate((el) => getComputedStyle(el).color);

  describe('the Findings tab', () => {
    const ROWS = 10; // the failing fixture: 5 gating, 1 baseline, 1 suppressed (each at 375, 768 and 1440) and 3 advisory perf findings (at 1440 only)
    /**
     * What the markup says of each card the page shows, in the order it shows them (a card hidden by its own `hidden` or by a hidden
     * group is not shown): its id, its level, its category, or the route of its Where line. The level and the category are what
     * the server wrote, so they are an oracle apart from the script's data.
     */
    const shown = (page: Page, what: 'id' | 'level' | 'category' | 'route'): Promise<string[]> =>
      page.evaluate((kind) => {
        const read = (card: Element): string => {
          if (kind === 'id') return card.getAttribute('data-finding') ?? '';
          if (kind === 'level') return card.getAttribute('data-level') ?? '';
          if (kind === 'category') return card.getAttribute('data-category') ?? '';
          return card.querySelector('[data-field="where"] code')?.textContent ?? '';
        };
        return [...document.querySelectorAll('#findings [data-finding]')].filter((card) => card.checkVisibility()).map(read);
      }, what);
    const shownIds = (page: Page): Promise<string[]> => shown(page, 'id');
    const shownRoutes = (page: Page): Promise<string[]> => shown(page, 'route');
    const shownLevels = (page: Page): Promise<string[]> => shown(page, 'level');
    const shownCategories = (page: Page): Promise<string[]> => shown(page, 'category');
    const status = (page: Page): Promise<string> => page.locator('#f-status').innerText();
    const hashOf = (page: Page): Promise<string> => page.evaluate(() => location.hash);
    const paramOf = async (page: Page, key: string): Promise<string | null> => new URLSearchParams((await hashOf(page)).split('?')[1] ?? '').get(key);

    it('the number of a level says how many of its cards a filter leaves, and its total without one', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      const numbers = (): Promise<Record<string, string>> =>
        page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#findings [data-level-group]')]
          .filter((group) => (group as HTMLElement).checkVisibility())
          .map((group) => [group.getAttribute('data-level') ?? group.getAttribute('data-level-group'), group.querySelector('.lv-n')?.textContent ?? ''])));
      const perLevel = async (): Promise<Map<string, number>> =>
        (await shownLevels(page)).reduce((sum, level) => sum.set(level, (sum.get(level) ?? 0) + 1), new Map<string, number>());
      try {
        const all = await perLevel();
        const before = await numbers();
        expect(before['must']).toBe(String(all.get('must')));
        await page.evaluate(() => { location.hash = '#findings?route=%2Fshop%2Froute-1'; });
        await expect.poll(() => status(page)).not.toBe(`Showing ${ROWS - 1} of ${ROWS} rows`);
        const left = await perLevel();
        expect(left.get('must')).toBeLessThan(all.get('must') as number); // control: the filter hides some of them
        expect((await numbers())['must']).toBe(`${left.get('must')} of ${all.get('must')}`);
        await page.evaluate(() => { location.hash = '#findings'; });
        await expect.poll(numbers).toEqual(before);
      } finally {
        await close();
      }
    });

    it('ignored cards are hidden until the toggle, which counts them', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await status(page)).toBe('Showing 9 of 10 rows');
        expect(await page.locator('label.check').innerText()).toBe(COPY.findings.ignoredToggle(1));
        const foldOpen = (): Promise<boolean> => page.locator('#findings details[data-fold="ignored"]').evaluate((el) => (el as HTMLDetailsElement).open);
        expect(await foldOpen()).toBe(false); // control: the fold is closed while the toggle is off
        await page.locator('#f-sup').check();
        expect(await shownIds(page)).toHaveLength(ROWS);
        expect(await foldOpen()).toBe(true); // the ignored card is shown because its fold is open
        expect(await status(page)).toBe('Showing 10 of 10 rows');
        expect(await paramOf(page, 'sup')).toBe('1');
        await page.locator('#f-sup').uncheck();
        expect(await foldOpen()).toBe(false);
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await hashOf(page)).toBe('#findings');
      } finally {
        await close();
      }
    });

    it('a heading with no card left under it is hidden, and shown again when its cards are', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        const headings = (): Promise<string[]> =>
          page.evaluate(() => [...document.querySelectorAll('#findings [data-level-group]')].filter((g) => g.checkVisibility()).map((g) => g.getAttribute('data-level-group') ?? ''));
        expect(await headings()).toEqual(['must', 'should', 'look']); // control: three levels hold cards, the ignored one is hidden with its only card
        await page.goto(`${failServer.url}/report.html#findings?level=must`);
        expect(await headings()).toEqual(['must']);
        await page.locator('#f-clear').click();
        expect(await headings()).toEqual(['must', 'should', 'look']);
      } finally {
        await close();
      }
    });

    it('an old link with gate=gating shows only the must-fix findings', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?gate=gating' });
      try {
        expect(await shownLevels(page)).toEqual(Array(5).fill('must'));
        expect(await status(page)).toBe('Showing 5 of 10 rows');
      } finally {
        await close();
      }
    });

    it('an old link with gate=advisory shows the cards that are not must fix, the ignored one hidden', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?gate=advisory' });
      try {
        const levels = await shownLevels(page);
        expect(levels).toHaveLength(4);
        expect(levels).not.toContain('must');
        expect(levels).not.toContain('ignored');
      } finally {
        await close();
      }
    });

    it('level= narrows the cards, and the status line names it with a Clear link that restores them', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?level=should' });
      try {
        const levels = await shownLevels(page);
        expect(levels.length).toBeGreaterThan(0);
        expect(new Set(levels)).toEqual(new Set(['should']));
        expect(await status(page)).toBe(`Showing ${levels.length} of 10 rows. Filtered by level Should fix. Clear`);
        await page.locator('#f-status a', { hasText: 'Clear' }).click();
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await status(page)).toBe('Showing 9 of 10 rows');
        expect(await hashOf(page)).toBe('#findings');
      } finally {
        await close();
      }
    });

    it('cat= narrows the cards and is named in the status line; a category the page does not know is ignored', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?cat=performance' });
      try {
        expect(await shownCategories(page)).toEqual(['performance', 'performance', 'performance']);
        expect(await status(page)).toBe('Showing 3 of 10 rows. Filtered by category Performance. Clear');
        await page.goto(`${failServer.url}/report.html#findings?cat=bogus&level=bogus`);
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await status(page)).toBe('Showing 9 of 10 rows');
      } finally {
        await close();
      }
    });

    it('the accessibility view is the cards of that category, opened from the link at the top of the tab', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        await page.locator('#findings .a11y-link a').click();
        // the script reads the address on hashchange, after the click returns
        await page.waitForFunction(() => document.getElementById('f-status')?.textContent?.includes('Filtered by category') === true);
        expect(await hashOf(page)).toBe('#findings?cat=a11y');
        const categories = await shownCategories(page);
        expect(categories.length).toBeGreaterThan(0);
        expect(new Set(categories)).toEqual(new Set(['a11y']));
        expect(categories.length).toBeLessThan(ROWS - 1); // control: the filter took cards out
      } finally {
        await close();
      }
    });

    // On the shuffled report the cards come in the opposite of level order in the data, so the order on screen is the markup's and not the report's.
    const RANK = ['must', 'should', 'look', 'ignored'];
    const ranks = (levels: string[]): number[] => levels.map((l) => RANK.indexOf(l));
    const ascending = (values: number[]): number[] => [...values].sort((a, b) => a - b);

    // What these two prove is the SERVER's markup order (the cards are written in level order) and the script's reading of the address
    // (the control says "level" for sort=flag, the 0.2 name, and for no key). A sort by level inside one category moves nothing, since
    // every card of a category has one level, so no test here claims the script ordered the cards by level.
    it.each(['flag', 'level'])('sort=%s shows level in the control, and the cards are in the markup\'s level order, must fix first, though the report lists the findings last', async (key) => {
      const { page, close } = await open(shuffledServer, WIDE, { hash: `#findings?sup=1&sort=${key}` });
      try {
        // control: the data block holds the report's order, which is not level order, so the order on the page is the markup's
        const reported = ranks((await page.evaluate(() => JSON.parse(document.getElementById('sj-findings')!.textContent!))).map((d: { level: string }) => d.level));
        expect(reported).not.toEqual(ascending(reported));
        expect(await page.locator('#f-sort').inputValue()).toBe('level'); // the script: flag is read as level
        const onPage = ranks(await shownLevels(page));
        expect(onPage).toHaveLength(ROWS);
        expect(onPage).toEqual(ascending(onPage));
        expect(onPage[0]).toBe(0);
      } finally {
        await close();
      }
    });

    it('with no sort key the cards are in the markup\'s level order and the sort control says level', async () => {
      const { page, close } = await open(shuffledServer, WIDE, { hash: '#findings?sup=1' });
      try {
        const onPage = ranks(await shownLevels(page));
        expect(onPage).toEqual(ascending(onPage));
        expect(await page.locator('#f-sort').inputValue()).toBe('level');
      } finally {
        await close();
      }
    });

    describe('the sort control', () => {
      it('orders the cards of a category by route or by screen size, and back to the report order', async () => {
        const { page, close } = await open(sortServer, WIDE, { hash: '#findings' });
        try {
          // control: the report lists /c, /a, /b, which is neither order below
          expect(await shownRoutes(page)).toEqual(['/c', '/a', '/b']);
          await page.locator('#f-sort').selectOption('route');
          expect(await shownRoutes(page)).toEqual(['/a', '/b', '/c']);
          expect(await hashOf(page)).toBe('#findings?sort=route');
          await page.locator('#f-sort').selectOption('width');
          expect(await shownRoutes(page)).toEqual(['/c', '/b', '/a']); // /c is at 375, /b at 768, /a at 1440
          expect(await hashOf(page)).toBe('#findings?sort=width');
          await page.locator('#f-sort').selectOption('level');
          expect(await shownRoutes(page)).toEqual(['/c', '/a', '/b']);
          expect(await hashOf(page)).toBe('#findings');
        } finally {
          await close();
        }
      });

      it('a hash restores the sort and its direction, and the control shows it', async () => {
        const { page, close } = await open(sortServer, WIDE, { hash: '#findings?sort=route&dir=desc' });
        try {
          expect(await shownRoutes(page)).toEqual(['/c', '/b', '/a']);
          expect(await page.locator('#f-sort').inputValue()).toBe('route');
          // choosing another sort starts again from the first direction: route is ascending again, where the address had it descending
          await page.locator('#f-sort').selectOption('width');
          expect(await paramOf(page, 'sort')).toBe('width');
          await page.locator('#f-sort').selectOption('route');
          expect(await shownRoutes(page)).toEqual(['/a', '/b', '/c']);
          expect(await paramOf(page, 'dir')).toBeNull();
        } finally {
          await close();
        }
      });

      it('keeps every card under its own level and category', async () => {
        const { page, close } = await open(failServer, WIDE, { hash: '#findings?sort=route' });
        try {
          const places = await page.evaluate(() =>
            [...document.querySelectorAll('#findings [data-finding]')].map((card) => ({
              level: card.getAttribute('data-level'),
              category: card.getAttribute('data-category'),
              inLevel: card.closest('[data-level-group]')?.getAttribute('data-level-group'),
              inCategory: card.closest('[data-category-group]')?.getAttribute('data-category-group'),
            })),
          );
          expect(places).toHaveLength(ROWS);
          for (const place of places) expect(place).toEqual({ level: place.inLevel, category: place.inCategory, inLevel: place.level, inCategory: place.category });
        } finally {
          await close();
        }
      });
    });

    it('with scripts off every card is shown but the ignored one, which waits in a closed fold a reader opens; the controls and Copy buttons are not shown', async () => {
      const { page, close } = await open(failServer, WIDE, { javaScriptEnabled: false, hash: '#findings' });
      try {
        const cards = page.locator('#findings [data-finding]');
        expect(await cards.count()).toBe(ROWS);
        const ignored = page.locator('#findings [data-finding][data-level="ignored"]');
        expect(await ignored.count()).toBe(1);
        for (let i = 0; i < ROWS; i++) {
          const isIgnored = (await cards.nth(i).getAttribute('data-level')) === 'ignored';
          expect(await cards.nth(i).isVisible(), `card ${i}`).toBe(!isIgnored);
        }
        // the fold names what it holds, and opening it shows the card at full length
        const fold = page.locator('#findings details[data-fold="ignored"] > summary');
        expect(await fold.innerText()).toBe(COPY.findings.ignoredFold(1));
        await fold.click();
        expect(await ignored.isVisible()).toBe(true);
        expect(await page.locator('#f-route').isVisible()).toBe(false);
        expect(await page.locator('#f-sort').isVisible()).toBe(false);
      } finally {
        await close();
      }
    });

    it('the search narrows the cards and the count', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        await page.locator('#q').fill('image-alt');
        const lower = await shownIds(page);
        expect(lower).toHaveLength(1);
        expect(await status(page)).toBe('Showing 1 of 10 rows');
        expect(await hashOf(page)).toBe('#findings?q=image-alt');
        await page.locator('#q').fill('IMAGE-ALT');
        expect(await shownIds(page)).toEqual(lower);
        await page.locator('#q').fill('zzz');
        expect(await shownIds(page)).toHaveLength(0);
        expect(await status(page)).toBe('Showing 0 of 10 rows');
      } finally {
        await close();
      }
    });

    it.each([
      ['#f-route', '/shop/route-3', 'route', 1],
      ['#f-sev', 'medium', 'sev', 3],
      ['#f-check', 'console', 'check', 1],
      ['#f-gate', 'advisory', 'gate', 4],
      ['#w', '768', 'w', 6],
    ] as const)('the select %s set to %s narrows the cards', async (selector, value, key, cards) => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        await page.locator(selector).selectOption(value);
        expect(await shownIds(page)).toHaveLength(cards);
        expect(await status(page)).toBe(`Showing ${cards} of 10 rows`);
        expect(await paramOf(page, key)).toBe(value);
      } finally {
        await close();
      }
    });

    it('filters combine', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        await page.locator('#f-sev').selectOption('high');
        expect(await shownIds(page)).toHaveLength(2); // control: severity alone
        await page.locator('#f-gate').selectOption('gating');
        expect([...(await shownRoutes(page))].sort()).toEqual(['/shop/route-1', '/shop/route-3']);
        await page.locator('#f-clear').click();
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await hashOf(page)).toBe('#findings');
        expect(await page.locator('#f-sev').inputValue()).toBe('');
      } finally {
        await close();
      }
    });

    it('a hash restores the filters and the controls', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?sev=medium&sort=route' });
      try {
        expect([...(await shownRoutes(page))].sort()).toEqual(['/shop/route-1', '/shop/route-4', '/shop/route-5']);
        expect(await page.locator('#f-sev').inputValue()).toBe('medium');
        expect(await page.locator('#f-sort').inputValue()).toBe('route');
      } finally {
        await close();
      }
    });

    it('a value the select does not have is ignored', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?sev=bogus' });
      try {
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await page.locator('#f-sev').evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent ?? null)).toBe('All severities');
        // control: a value it has is applied, so the script read the address
        await page.goto(`${failServer.url}/report.html#findings?sev=medium`);
        expect(await shownIds(page)).toHaveLength(3);
      } finally {
        await close();
      }
    });

    it('a hostile search is only text', async () => {
      const baseline = await open(failServer, WIDE, { hash: '#findings' });
      const images = await baseline.page.evaluate(() => document.images.length);
      await baseline.close();
      const { page, close } = await open(failServer, WIDE);
      const dialogs: string[] = [];
      page.on('dialog', (d) => { dialogs.push(d.message()); void d.dismiss(); });
      try {
        await page.goto(`${failServer.url}/report.html#findings?q=<img src=x onerror=alert(1)>`);
        expect(await shownIds(page)).toHaveLength(0);
        expect(await page.locator('#q').inputValue()).toBe('<img src=x onerror=alert(1)>');
        expect(await page.evaluate(() => document.images.length)).toBe(images);
        expect(dialogs).toEqual([]);
      } finally {
        await close();
      }
    });

    it('a kind row on the Overview opens the cards of that kind only', async () => {
      const all = await open(failServer, WIDE, { hash: '#findings' });
      const unfiltered = (await shownIds(all.page)).length;
      await all.close();
      const { page, close } = await open(failServer, WIDE);
      try {
        await page.locator('#overview [data-part="details"] > summary').click();
        await page.locator('#overview [data-category="a11y"] a').click();
        await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
        expect(await visibleTabs(page)).toEqual(['findings']);
        expect(await paramOf(page, 'cat')).toBe('a11y');
        const categories = await shownCategories(page);
        expect(categories.length).toBeGreaterThan(0);
        expect(new Set(categories)).toEqual(new Set(['a11y']));
        expect(categories.length).toBeLessThan(unfiltered); // control: the filter took cards out
      } finally {
        await close();
      }
    });

    it('a route on the Overview opens the cards of that route only, and clears the other filters', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#overview?sev=high' });
      try {
        await page.locator('#overview [data-part="details"] > summary').click();
        await page.locator('#overview [data-part="by-route"] a[href="#findings?route=%2Fshop%2Froute-1"]').click();
        await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
        expect(await page.locator('#f-route').inputValue()).toBe('/shop/route-1');
        expect(await page.locator('#f-sev').inputValue()).toBe('');
        expect(await shownRoutes(page)).toEqual(['/shop/route-1', '/shop/route-1', '/shop/route-1', '/shop/route-1']);
      } finally {
        await close();
      }
    });

    describe('a route with no finding (D271 part 16)', () => {
      const CLEAN = '/shop/clean';
      let cleanServer: TestServer;
      beforeAll(async () => {
        const base = sheetReport();
        const report: Report = {
          ...base,
          pages: [
            ...base.pages,
            { route: CLEAN, url: `http://localhost:3100${CLEAN}`, viewport: 1440, kind: 'page', status: 200, durationMs: 300, metrics: { lcpMs: 900, cls: 0, inpMs: null, ttfbMs: 20 }, screenshot: 'screenshots/clean@1440.png' },
          ],
        };
        cleanServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-clean-'), report) });
      });
      afterAll(async () => {
        await cleanServer?.close();
      });

      const selectedRoute = (page: Page): Promise<string> =>
        page.locator('#f-route').evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.value ?? 'none');

      it('a click on it in the Routes tab shows no card, with the route chosen and a sentence that says why', async () => {
        const { page, close } = await open(cleanServer, WIDE, { hash: '#routes' });
        try {
          // the clean routes are in a fold of their own (D336): open it, then the route
          await page.locator('#routes [data-part="clean-routes"] > summary').click();
          await page.locator(`#routes a[data-route="${CLEAN}"]`).click();
          await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
          expect(await shownIds(page)).toEqual([]);
          expect(await selectedRoute(page)).toBe(CLEAN);
          expect(await status(page)).toBe(`Showing 0 of 10 rows. No finding is on ${CLEAN}.`);
          expect(await hashOf(page)).toBe('#findings?route=%2Fshop%2Fclean');
          // control: a route that has findings still shows its cards from the same page
          await page.locator('#f-route').selectOption('/shop/route-1');
          expect((await shownIds(page)).length).toBeGreaterThan(0);
          expect(await status(page)).not.toContain('No finding is on');
        } finally {
          await close();
        }
      });

      it('the address keeps the view: the same hash opens the same empty list, and Clear filters brings the cards back', async () => {
        const { page, close } = await open(cleanServer, WIDE, { hash: '#findings?route=%2Fshop%2Fclean' });
        try {
          expect(await shownIds(page)).toEqual([]);
          expect(await selectedRoute(page)).toBe(CLEAN);
          await page.locator('#f-clear').click();
          expect(await shownIds(page)).toHaveLength(ROWS - 1);
          expect(await selectedRoute(page)).toBe('');
          // the option made for the clean route is gone with the filter
          expect(await page.locator('#f-route option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).not.toContain(CLEAN);
        } finally {
          await close();
        }
      });
    });

    it('the filters are reachable by keyboard and show focus', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        await page.locator('#q').focus();
        const reached: string[] = [];
        const outlines: string[] = [];
        for (let i = 0; i < 9; i++) {
          await page.keyboard.press('Tab');
          reached.push(await activeTabId(page));
          outlines.push(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle));
        }
        expect(reached).toEqual(['w', 'f-a11y', 'f-route', 'f-sev', 'f-check', 'f-gate', 'f-sort', 'f-sup', 'f-clear']);
        for (const [i, style] of outlines.entries()) expect(style, reached[i]).not.toBe('none');
      } finally {
        await close();
      }
    });

    it('a preview opens the screenshot of the run', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        await page.locator('#findings details.shot summary').first().click();
        await page.waitForFunction(() => {
          const img = document.querySelector<HTMLImageElement>('#findings details.shot[open] img');
          return img !== null && img.complete && img.naturalWidth > 0;
        });
        const src = await page.locator('#findings details.shot[open] img').first().evaluate((img) => (img as HTMLImageElement).currentSrc);
        expect(src.startsWith(`${failServer.url}/screenshots/`)).toBe(true);
      } finally {
        await close();
      }
    });

    it('on a phone, shows the picture of a layout finding without a click, at most 520 px tall and no wider than the screen', async () => {
      const path = 'screenshots/marked@375.png';
      const base = sheetReport();
      const finding = { ...base.findings[0]!, source: 'overflow' as const, status: 'new' as const, evidence: { screenshot: path, pictures: [{ path, viewport: 375, box: true, edge: 375 }] } };
      const dir = await writeReportFixture(await makeTempDir('sj-rep-page-marked-'), { ...base, findings: [finding] });
      // a picture far taller than the card: the fixture's own PNG is 6 px tall
      const tall = await browser.newPage({ viewport: { width: 800, height: 1600 } });
      await tall.screenshot({ path: `${dir}/${path}` });
      await tall.close();
      const server = await startServer({ dir });
      const { page, close } = await open(server, 390, { hash: '#findings' });
      try {
        const image = page.locator('#findings div.shot img');
        await image.scrollIntoViewIfNeeded();
        await page.waitForFunction(() => document.querySelector<HTMLImageElement>('#findings div.shot img')!.naturalHeight > 0);
        expect(await image.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(520);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
        expect(await page.locator('#findings figcaption').first().innerText()).toBe('The box marks the element. The dashed line is the right edge of the 375 px screen.');
      } finally {
        await close();
        await server.close();
      }
    });

    describe('the Copy control of a URL', () => {
      const URL_ONE = `${catchAll.run.baseURL}/p/001`;
      const copyButton = '#findings [data-part="urls"] [data-copy]';

      it('puts the URL on the clipboard and says so', async () => {
        const { page, close } = await open(urlServer, WIDE, { hash: '#findings', permissions: ['clipboard-read', 'clipboard-write'] });
        try {
          await page.locator('#findings details.more summary').first().click();
          expect(await page.locator('#findings [data-url]').allInnerTexts()).toEqual([URL_ONE]); // control: this is the URL the page lists
          expect(await page.locator(copyButton).innerText()).toBe(COPY.findings.copy);
          await page.locator(copyButton).click();
          await page.waitForFunction((word) => document.querySelector('#findings [data-copy]')?.textContent === word, COPY.findings.copied);
          expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(URL_ONE);
        } finally {
          await close();
        }
      });

      it('selects the URL instead, and raises no error, when the clipboard refuses', async () => {
        const { page, close } = await open(urlServer, WIDE, { hash: '#findings' });
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        try {
          await page.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('refused')) } });
          });
          await page.locator('#findings details.more summary').first().click();
          await page.locator(copyButton).click();
          await page.waitForFunction(() => window.getSelection()?.toString() !== '');
          expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(URL_ONE);
          expect(errors).toEqual([]);
        } finally {
          await close();
        }
      });

      it('is not there with scripts off, where the URL is still text', async () => {
        const { page, close } = await open(urlServer, WIDE, { javaScriptEnabled: false, hash: '#findings' });
        try {
          await page.locator('#findings details.more summary').first().click();
          expect(await page.locator('#findings [data-url]').allInnerTexts()).toEqual([URL_ONE]); // control: the URL is on the page
          expect(await page.locator(copyButton).isVisible()).toBe(false);
        } finally {
          await close();
        }
      });
    });
  });
});
