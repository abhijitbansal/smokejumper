import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { COPY, THEME, type ReportExtras } from '@smokejumper/report';
import { passReport, sheetExtras, sheetReport, writeReportFixture } from './report-fixture';
import { referenceReport } from './reference-fixture';
import { rgbOf, GROUND, WIDE, HEIGHT, catchAll, sortReport } from './report-page-shared';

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

  it('the page takes its colours from the theme', async () => {
    const fail = await open(failServer, WIDE);
    try {
      expect(await fail.page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(GROUND);
      expect(await colourOf(fail.page, '[data-part="verdict"][data-verdict="fail"]')).toBe(rgbOf(THEME.light.fail));
    } finally {
      await fail.close();
    }
    // control: a passing run takes the pass colour, so the fail colour above is the verdict's and not a default
    const pass = await open(passServer, WIDE);
    try {
      expect(await colourOf(pass.page, '[data-part="verdict"][data-verdict="pass"]')).toBe(rgbOf(THEME.light.pass));
    } finally {
      await pass.close();
    }
  });

  it('in Night the verdict and the AI mark of the legend take the dark values of the theme', async () => {
    const { page, close } = await open(failServer, WIDE, { mode: 'night' });
    try {
      expect(await colourOf(page, '[data-part="verdict"]')).toBe(rgbOf(THEME.dark.fail));
      expect(await colourOf(page, '[data-part="legend"] .lg-ai')).toBe(rgbOf(THEME.dark.ai));
    } finally {
      await close();
    }
  });

  describe('Day and Night', () => {
    const backgroundOf = (page: Page): Promise<string> => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const modeOf = (page: Page): Promise<string | null> => page.evaluate(() => document.documentElement.getAttribute('data-mode'));
    const stored = (page: Page): Promise<string | null> => page.evaluate(() => localStorage.getItem('sj-report-mode'));
    const toggle = (page: Page) => page.getByRole('button', { name: COPY.shell.modeToggle });

    it('is Day when nothing is stored, even on a computer that prefers dark', async () => {
      const { page, close } = await open(failServer, WIDE, { colorScheme: 'dark' });
      try {
        expect(await modeOf(page)).toBe('day');
        expect(await backgroundOf(page)).toBe(GROUND);
        expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true); // control: the computer does prefer dark
        expect(await toggle(page).getAttribute('aria-pressed')).toBe('false');
      } finally {
        await close();
      }
    });

    it('is Night from a stored choice, drawn in the Night values and with the switch pressed', async () => {
      const { page, close } = await open(failServer, WIDE, { mode: 'night' });
      try {
        expect(await modeOf(page)).toBe('night');
        expect(await backgroundOf(page)).toBe(rgbOf(THEME.dark.bg));
        expect(await toggle(page).getAttribute('aria-pressed')).toBe('true');
      } finally {
        await close();
      }
    });

    it('the switch flips the page, keeps the choice, and a reload restores it', async () => {
      const { page, close } = await open(failServer, WIDE);
      try {
        expect(await toggle(page).isVisible()).toBe(true);
        await toggle(page).click();
        expect(await modeOf(page)).toBe('night');
        expect(await backgroundOf(page)).toBe(rgbOf(THEME.dark.bg));
        expect(await toggle(page).getAttribute('aria-pressed')).toBe('true');
        expect(await stored(page)).toBe('night');
        await page.reload();
        expect(await modeOf(page)).toBe('night');
        await toggle(page).click();
        expect(await modeOf(page)).toBe('day');
        expect(await backgroundOf(page)).toBe(GROUND);
        expect(await stored(page)).toBe('day');
        await page.reload();
        expect(await modeOf(page)).toBe('day');
      } finally {
        await close();
      }
    });

    it('the switch is reachable by keyboard and shows focus', async () => {
      const { page, close } = await open(failServer, WIDE);
      try {
        await toggle(page).focus();
        expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).not.toBe('none');
        await page.keyboard.press('Enter');
        expect(await modeOf(page)).toBe('night');
      } finally {
        await close();
      }
    });

    it('does not paint a Day frame before a stored Night: the mode is set before the body exists', async () => {
      const context = await browser.newContext({ viewport: { width: WIDE, height: HEIGHT }, colorScheme: 'light' });
      await blockNonLoopback(context);
      await context.addInitScript(() => {
        try { localStorage.setItem('sj-report-mode', 'night'); } catch { /* storage refused */ }
        const seen: string[] = [];
        (window as unknown as { __seen: string[] }).__seen = seen;
        new MutationObserver((records) => {
          for (const r of records) {
            if (r.type === 'attributes') seen.push(`mode:${(r.target as HTMLElement).getAttribute('data-mode')}`);
            for (const added of r.addedNodes) if ((added as HTMLElement).tagName === 'BODY') seen.push('body');
          }
        }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-mode'] });
      });
      try {
        const page = await context.newPage();
        await page.goto(`${failServer.url}/report.html`);
        const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
        expect(seen.indexOf('mode:night')).toBeGreaterThanOrEqual(0);
        expect(seen.indexOf('body')).toBeGreaterThanOrEqual(0);
        expect(seen.indexOf('mode:night')).toBeLessThan(seen.indexOf('body'));
      } finally {
        await context.close();
      }
    });

    it('stays Day, and raises no error, when the browser refuses its storage; the switch still works for the visit', async () => {
      const context = await browser.newContext({ viewport: { width: WIDE, height: HEIGHT }, colorScheme: 'light' });
      await blockNonLoopback(context);
      await context.addInitScript(() => {
        Object.defineProperty(window, 'localStorage', { get: () => { throw new DOMException('blocked', 'SecurityError'); } });
      });
      const problems: string[] = [];
      try {
        const page = await context.newPage();
        page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
        page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
        await page.goto(`${failServer.url}/report.html`);
        expect(await modeOf(page)).toBe('day');
        await toggle(page).click();
        expect(await modeOf(page)).toBe('night'); // the click is the proof that the script went on past the refused storage
        expect(problems).toEqual([]);
      } finally {
        await context.close();
      }
    });

    it('prints in Day even when the page is in Night', async () => {
      const { page, close } = await open(failServer, WIDE, { mode: 'night' });
      try {
        expect(await backgroundOf(page)).toBe(rgbOf(THEME.dark.bg)); // control: on screen it is Night
        await page.emulateMedia({ media: 'print' });
        expect(await backgroundOf(page)).toBe(GROUND);
        expect(await toggle(page).isVisible()).toBe(false);
      } finally {
        await close();
      }
    });

    it('with scripts off the page is Day and has no switch', async () => {
      const { page, close } = await open(failServer, WIDE, { javaScriptEnabled: false, colorScheme: 'dark', mode: 'night' });
      try {
        expect(await backgroundOf(page)).toBe(GROUND);
        expect(await page.locator('[data-part="mode-toggle"]').isVisible()).toBe(false);
      } finally {
        await close();
      }
    });
  });

  describe('the scanned address and the stats under the title', () => {
    it.each([['1280 x 800', 1280, 800], ['390 x 844', 390, 844]] as const)('are on the first screen with the verdict, at %s', async (_label, width, height) => {
      const { page, close } = await open(failServer, width, { height });
      try {
        const url = page.locator('header a.scanned-url');
        expect(await url.innerText()).toBe('http://localhost:3100');
        expect(await url.getAttribute('href')).toBe('http://localhost:3100');
        const urlBox = await box(page, 'header .scanned-url');
        const stats = await box(page, 'header [data-part="run-stats"]');
        const verdict = await box(page, '#overview [data-part="verdict"]');
        expect(urlBox.y + urlBox.height).toBeLessThanOrEqual(stats.y); // the address comes first
        expect(stats.y + stats.height).toBeLessThanOrEqual(height);
        expect(verdict.y + verdict.height).toBeLessThanOrEqual(height);
        // the address is the large type of the header: bigger than the stats line under it
        const sizes = await page.evaluate(() => [...['header .scanned-url', 'header .stats']].map((sel) => parseFloat(getComputedStyle(document.querySelector(sel)!).fontSize)));
        expect(sizes[0]!).toBeGreaterThan(sizes[1]!);
      } finally {
        await close();
      }
    });

    // counted by hand from the fixture: route-1 and the skipped route-3 are pages (2 URLs), the journey page of route-2 is a third route and no URL,
    // route-1 ran at 375 and 1440 (2 checks; the skipped one is none), 5 gating findings of their own groups, 1 non-gating one of medium severity
    it('show the numbers of the run, counted by hand from the fixture', async () => {
      const { page, close } = await open(failServer, WIDE);
      try {
        expect(await page.locator('header [data-part="run-stats"] li').allInnerTexts()).toEqual([
          '2 URLs visited', '3 routes', '2 screen sizes', '2 checks', '5 Must fix', '1 Should fix', 'took 48 s', '2026-12-06 09:00 UTC',
        ]);
      } finally {
        await close();
      }
    });

    describe('with a very long address', () => {
      const LONG = `https://example.test/${'segment/'.repeat(90)}end`;
      let longServer: TestServer;
      beforeAll(async () => {
        const base = sheetReport();
        longServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-longurl-'), { ...base, run: { ...base.run, baseURL: LONG } }) });
      });
      afterAll(async () => {
        await longServer?.close();
      });

      it.each([['1280 x 800', 1280, 800], ['390 x 844', 390, 844]] as const)('keeps the full text in the title, clamps it to two lines and keeps the fix list on the first screen, at %s', async (_label, width, height) => {
        const { page, close } = await open(longServer, width, { height });
        try {
          const url = page.locator('header a.scanned-url');
          expect(await url.getAttribute('title')).toBe(LONG);
          const lines = await url.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
          expect(lines).toBe(2);
          expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
          for (const selector of ['#overview [data-part="verdict"]', '#overview [data-fix]']) {
            const found = await box(page, selector);
            expect(found.y + found.height, selector).toBeLessThanOrEqual(height);
          }
        } finally {
          await close();
        }
      });
    });
  });

  describe('the Routes tab', () => {
    const FIRST_SHOT = '/screenshots/route-1@375.png';
    /** The first thumbnail image, scrolled into view and loaded (it is lazy, so it loads only near the viewport). */
    async function loadedThumb(page: Page): Promise<{ naturalWidth: number; currentSrc: string; loading: string }> {
      const img = page.locator('#routes a.thumb img').first();
      await img.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const first = document.querySelector<HTMLImageElement>('#routes a.thumb img');
        return first !== null && first.complete && first.naturalWidth > 0;
      });
      return img.evaluate((el) => ({ naturalWidth: (el as HTMLImageElement).naturalWidth, currentSrc: (el as HTMLImageElement).currentSrc, loading: (el as HTMLImageElement).loading }));
    }
    /** The elements of the Routes tab with this width that have a box on the page. */
    const drawnAt = (page: Page, width: string): Promise<number> =>
      page.evaluate((w) => [...document.querySelectorAll(`#routes [data-w="${w}"]`)].filter((el) => el.getClientRects().length > 0).length, width);

    it('a thumbnail loads from the run folder', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#routes' });
      try {
        const thumb = await loadedThumb(page);
        expect(thumb.naturalWidth).toBeGreaterThan(0);
        expect(thumb.currentSrc).toBe(`${failServer.url}${FIRST_SHOT}`);
        expect(thumb.loading).toBe('lazy');
      } finally {
        await close();
      }
    });

    it('a thumbnail has the box the stylesheet gives it', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#routes' });
      try {
        const box = await page.locator('#routes a.thumb img').first().boundingBox();
        expect(box === null ? null : { width: box.width, height: box.height }).toEqual({ width: THEME.layout.thumbWidth, height: Math.round((THEME.layout.thumbWidth * 2) / 3) });
      } finally {
        await close();
      }
    });

    it('a click on a thumbnail opens the full image', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#routes' });
      try {
        await page.locator('#routes a.thumb').first().click();
        await page.waitForURL(`${failServer.url}${FIRST_SHOT}`);
        expect(page.url()).toBe(`${failServer.url}${FIRST_SHOT}`);
      } finally {
        await close();
      }
    });

    it('a click on a route filters Findings to it', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#routes' });
      try {
        await page.locator('#routes a[data-route="/shop/route-1"]').click();
        await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
        expect(await visibleTabs(page)).toEqual(['findings']);
        expect(await page.locator('#f-route').inputValue()).toBe('/shop/route-1');
        const shown = await page.evaluate(() => [...document.querySelectorAll('#findings [data-finding]')].filter((card) => card.checkVisibility()).map((card) => card.querySelector('[data-field="where"] code')?.textContent ?? ''));
        expect(shown.length).toBeGreaterThan(0);
        for (const route of shown) expect(route).toBe('/shop/route-1');
        // control: the report has cards of other routes, so the filter left them out
        expect(await page.locator('#findings [data-finding]').count()).toBeGreaterThan(shown.length);
        expect(await page.evaluate(() => location.hash)).toBe('#findings?route=%2Fshop%2Froute-1');
      } finally {
        await close();
      }
    });

    it('each count of a route opens as many cards as it says, all of that route', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#routes' });
      try {
        const links = await page.locator('#routes .items a').evaluateAll((all) => all.map((a) => ({ href: a.getAttribute('href') ?? '', n: Number.parseInt(a.textContent ?? '', 10) })));
        expect(new Set(links.map((l) => l.href.split('level=')[1]))).toEqual(new Set(['must', 'should', 'look'])); // control: every level is tried
        const opened: typeof links = [];
        for (const { href } of links) {
          await page.evaluate(() => { location.hash = '#routes'; });
          await page.locator(`#routes .items a[href="${href}"]`).evaluate((a) => (a as HTMLElement).click());
          await page.waitForFunction((hash) => location.hash === hash && !(document.getElementById('findings') as HTMLElement).hidden, href.replaceAll('%20', '+'));
          opened.push({ href, n: await page.locator('#findings [data-finding]').evaluateAll((cards) => cards.filter((card) => card.checkVisibility()).length) });
        }
        expect(opened).toEqual(links);
      } finally {
        await close();
      }
    });

    it('the width select hides the marks and thumbnails of other widths', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#routes' });
      try {
        expect(await drawnAt(page, '1440')).toBeGreaterThan(0); // control: with All widths a 1440 element is drawn
        expect(await drawnAt(page, '375')).toBeGreaterThan(0);
        await page.locator('#w').selectOption('375');
        expect(await drawnAt(page, '1440')).toBe(0);
        expect(await drawnAt(page, '375')).toBeGreaterThan(0);
        // the marks and the thumbnails are both among the hidden (a locator that matches nothing is also "not visible", so count first)
        for (const selector of ['#routes [data-width-mark][data-w="1440"]', '#routes a.thumb[data-w="1440"]']) {
          expect(await page.locator(selector).count(), selector).toBeGreaterThan(0);
          expect(await page.locator(selector).first().isVisible(), selector).toBe(false);
        }
        // control: the width that was chosen still shows both
        for (const selector of ['#routes [data-width-mark][data-w="375"]', '#routes a.thumb[data-w="375"]']) expect(await page.locator(selector).first().isVisible(), selector).toBe(true);
      } finally {
        await close();
      }
    });

    describe('the tag filter', () => {
      let tagServer: TestServer;
      beforeAll(async () => {
        const { report, extras } = referenceReport('buggy-shop');
        tagServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-tags-'), report, extras) });
      });
      afterAll(async () => {
        await tagServer?.close();
      });

      /** The routes of the rows the filter shows (not `hidden`), and every row's route with its tags: the tags are the page's own `data-tags`, so the oracle is not the script's. */
      const rowsOf = (page: Page): Promise<Array<{ route: string; tags: string[]; hidden: boolean }>> =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('#routes [data-route-row]')].map((row) => ({
            route: row.getAttribute('data-route-row') ?? '',
            tags: (row.getAttribute('data-tags') ?? '').split(' ').filter((tag) => tag !== ''),
            hidden: row.hasAttribute('hidden'),
          })),
        );
      const hashOf = (page: Page): Promise<string> => page.evaluate(() => location.hash);
      const elementCount = (page: Page): Promise<number> => page.evaluate(() => document.querySelectorAll('*').length);

      it('a click on a tag shows only the routes that hold it, and the address keeps the tag', async () => {
        const { page, close } = await open(tagServer, WIDE, { hash: '#routes' });
        try {
          const before = await rowsOf(page);
          expect(before.every((row) => !row.hidden)).toBe(true);
          expect(before.some((row) => !row.tags.includes('checkout'))).toBe(true); // control: the filter has rows to leave out
          await page.locator('#routes [data-tag="checkout"]').click();
          const after = await rowsOf(page);
          const expected = before.filter((row) => row.tags.includes('checkout')).map((row) => row.route);
          expect(expected.length).toBeGreaterThan(0);
          expect(after.filter((row) => !row.hidden).map((row) => row.route)).toEqual(expected);
          // the rows that match have a box: a match in the fold of the clean routes opens it
          expect(await page.locator('#routes [data-route-row]:not([hidden])').evaluateAll((rows) => rows.every((row) => row.checkVisibility()))).toBe(true);
          expect(await page.locator('#routes [data-tag="checkout"]').getAttribute('aria-pressed')).toBe('true');
          expect(await hashOf(page)).toBe('#routes?tag=checkout');
          // a second click clears it
          await page.locator('#routes [data-tag="checkout"]').click();
          expect((await rowsOf(page)).every((row) => !row.hidden)).toBe(true);
          expect(await hashOf(page)).toBe('#routes');
        } finally {
          await close();
        }
      });

      it('the address opens the same filtered list', async () => {
        const { page, close } = await open(tagServer, WIDE, { hash: '#routes?tag=checkout' });
        try {
          const rows = await rowsOf(page);
          expect(rows.filter((row) => !row.hidden).map((row) => row.route)).toEqual(rows.filter((row) => row.tags.includes('checkout')).map((row) => row.route));
          expect(rows.some((row) => row.hidden)).toBe(true); // control: the filter is on
          expect(await page.locator('#routes [data-tag="checkout"]').getAttribute('aria-pressed')).toBe('true');
        } finally {
          await close();
        }
      });

      for (const [name, hash] of [
        ['a tag no route holds', '#routes?tag=nope'],
        ['markup in the tag', '#routes?tag=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E'],
        ['an empty tag', '#routes?tag='],
      ] as const) {
        it(`${name} in the address is no filter: every row shows, nothing is added and the console is quiet`, async () => {
          const context = await browser.newContext({ viewport: { width: WIDE, height: 900 }, colorScheme: 'light' });
          await blockNonLoopback(context);
          const problems: string[] = [];
          try {
            const baseline = await context.newPage();
            await baseline.goto(`${tagServer.url}/report.html#routes`);
            const baselineCount = await elementCount(baseline);
            const page = await context.newPage();
            page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
            page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
            await page.goto(`${tagServer.url}/report.html${hash}`);
            const rows = await rowsOf(page);
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.every((row) => !row.hidden)).toBe(true);
            expect(await elementCount(page)).toBe(baselineCount); // control: the same page without the tag has the same elements
            expect(await page.locator('#routes [data-tag][aria-pressed="true"]').count()).toBe(0);
            expect(problems).toEqual([]);
          } finally {
            await context.close();
          }
        });
      }

      it('with scripts off every row is there, the filter is not shown and the tags read as text', async () => {
        const { page, close } = await open(tagServer, WIDE, { javaScriptEnabled: false, hash: '#routes' });
        try {
          const rows = await rowsOf(page);
          expect(rows.length).toBeGreaterThan(0);
          expect(rows.every((row) => !row.hidden)).toBe(true);
          expect(await page.locator('#routes [data-part="tag-filter"]').isVisible()).toBe(false);
          const text = await page.locator('#routes [data-spec-fact="tags"]').allTextContents();
          expect(text.some((line) => line.includes('checkout'))).toBe(true); // control: the tag is on the page as text
        } finally {
          await close();
        }
      });
    });

    it('with scripts off the thumbnails are still images of the run', async () => {
      const { page, close } = await open(failServer, WIDE, { javaScriptEnabled: false, hash: '#routes' });
      try {
        const thumb = await loadedThumb(page);
        expect(thumb.naturalWidth).toBeGreaterThan(0);
        expect(thumb.currentSrc).toBe(`${failServer.url}${FIRST_SHOT}`);
      } finally {
        await close();
      }
    });
  });

  it('the page logs no error', async () => {
    const context = await browser.newContext({ viewport: { width: WIDE, height: 900 }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    try {
      await page.goto(`${failServer.url}/report.html`);
      // a plain locator: the tab roles exist only when the script ran, and a refused script must fail on its console error
      await page.locator('nav.tabs a[href="#routes"]').click();
      await page.evaluate(() => 0); // let any report of a refused script arrive
      expect(problems).toEqual([]);
      expect(await visibleTabs(page)).toEqual(['routes']); // control: the script ran, so the CSP allowed it
    } finally {
      await context.close();
    }
  });
});
