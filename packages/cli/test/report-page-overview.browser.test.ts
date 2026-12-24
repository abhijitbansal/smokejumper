import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Finding, Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { latestRun, page as cleanPage, runCli, tempProject } from './helpers';
import { COPY, THEME, type ReportExtras } from '@smokejumper/report';
import { sheetExtras, sheetReport, writeReportFixture } from './report-fixture';
import { referenceReport } from './reference-fixture';
import { rgbOf, WIDE, HEIGHT, TABS, useWideFace } from './report-page-shared';

/** The finish review of the Overview (2026-12-14): the shape of the bands, the quiet rows, the phone layout and the faces. */
describe('the Overview of report.html after the finish review', () => {
  const PHONE = 390;
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    // sheetReport() has one route with bands. /r4 adds a short row (no note, a short name, a requests value with no range) beside its tall one,
    // and /checkout/confirmation the long route and the numbers of a real capture (24 ms, 173 KB, 37 requests)
    const base = sheetReport();
    const page = (route: string, lcpMs: number) => ({ route, url: `http://localhost:3100${route}`, viewport: 1440, kind: 'page' as const, status: 200, durationMs: 800, metrics: { lcpMs, cls: 0, inpMs: null, ttfbMs: 20 } });
    // /perf/heavy-page is the long route of a real run, with the check ids that split in its capture ("duplicate-requests", "perf heavy-page")
    const heavy = (i: number, over: Partial<Finding>): Finding => ({
      ...base.findings[1]!, id: `h${String(i).padStart(11, '0')}`, fingerprint: `h${i}`.padEnd(64, 'e'), groupKey: `h${i}`.padEnd(64, 'f'), route: '/perf/heavy-page', url: 'http://localhost:3100/perf/heavy-page', ...over,
    });
    const findings = [
      ...base.findings,
      heavy(1, { source: 'duplicate-requests', message: 'GET /api/cart was requested 2 times within 0 ms' }),
      heavy(2, { source: 'perf', gating: false, severity: 'low', viewports: [1440], message: 'The page transfers 3774.0 KB', details: { ruleId: 'heavy-page', actual: 3_864_576, threshold: 3_145_728, unit: 'bytes' } }),
    ];
    // the same long route in the three tables that list it in a cell of their own: Lighthouse (Performance), Flows (Routes) and Judgments (Review)
    const lighthouse = { formFactor: 'mobile' as const, scores: { performance: 0.5, accessibility: 0.9, bestPractices: 0.8, seo: 1 }, opportunities: [], report: 'lighthouse/heavy.json' };
    const flow = { specId: 's', route: '/perf/heavy-page', flowId: 'open-the-page', viewport: 1440, status: 'passed' as const, attempts: 1, steps: [], modelCalls: 0, durationMs: 10 };
    const judgment = { specId: 's', route: '/perf/heavy-page', invariant: 'the page is not heavy', verdict: 'pass' as const, reason: 'It is light.', evidence: {} };
    const report: Report = {
      ...base,
      findings,
      pages: [...base.pages, page('/r4', 1000), page('/checkout/confirmation', 24), { ...page('/perf/heavy-page', 900), lighthouse }],
      flows: [flow],
      judgments: [judgment],
    };
    const network = (route: string, requests: number, transferBytes: number) => ({
      route, viewport: 1440, requestLog: 'requests/x@1440.json', requests, transferBytes, failedCount: 0, failed: [], slowest: [], thirdParty: { requests: 0, transferBytes: 0, share: 0 },
    });
    const extras = sheetExtras();
    const withNetwork: ReportExtras = { ...extras, network: { pages: [...(extras.network?.pages ?? []), network('/r4', 12, 500_000), network('/checkout/confirmation', 37, 177_000), network('/perf/heavy-page', 41, 3_864_576)], notAnalyzed: extras.network?.notAnalyzed ?? [] } };
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-finish-'), report, withNetwork) });
  });
  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  async function open(width: number, height = HEIGHT, hash = ''): Promise<{ page: Page; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html${hash}`);
    return { page, close: () => context.close() };
  }

  async function box(page: Page, selector: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const found = await page.locator(selector).first().boundingBox();
    if (found === null) throw new Error(`${selector} has no box`);
    return found;
  }

  it('under print the phone rules do not apply: there is no arrow on the tab strip', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      // control: on screen at this width the arrow button is there and drawn
      await page.locator('nav.tabs .tabs-next').waitFor({ state: 'visible' });
      await page.emulateMedia({ media: 'print' });
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('nav.tabs .tabs-next')!).display)).toBe('none');
    } finally {
      await close();
    }
  });

  /**
   * The strip of tabs (`.tabs-strip`, the box of the list that scrolls; the search is outside it): whether the last tab is beyond the
   * strip's right edge (as scrolled now), and whether the arrow button is drawn: it is a real button, there (not `hidden`, not
   * `display:none`) only while more tabs lie beyond the edge (`.more`), and it takes no room in the strip.
   */
  const stripState = (page: Page) =>
    page.locator('nav.tabs').evaluate((nav) => {
      const strip = nav.querySelector('.tabs-strip')!;
      const next = nav.querySelector('.tabs-next') as HTMLElement;
      const last = nav.querySelector('li:last-child a')!.getBoundingClientRect();
      return {
        lastTabBeyondEdge: last.right > strip.getBoundingClientRect().right + 0.5,
        arrowDrawn: !next.hidden && getComputedStyle(next).display !== 'none',
        scrollWidth: strip.scrollWidth,
        clientWidth: strip.clientWidth,
      };
    });
  /** Scrolls the strip to its end (or its start). */
  const scrollStrip = (page: Page, to: 'end' | 'start') =>
    page.locator('nav.tabs .tabs-strip').evaluate((strip, where) => { strip.scrollLeft = where === 'end' ? strip.scrollWidth : 0; }, to);
  /** Resolves when the arrow is gone (`hidden`), or drawn: the script answers the scroll event, so wait for it, no timer. */
  const arrowIs = (page: Page, drawn: boolean) =>
    page.waitForFunction((want) => !(document.querySelector('nav.tabs .tabs-next') as HTMLElement).hidden === want, drawn);

  it('when the tabs fit, the strip does not scroll and has no arrow (D271 part 17)', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      // small tabs: with a wide fallback face (Linux) the seven tabs at their own size are wider than 900 px, where the page's side padding is another one
      await page.addStyleTag({ content: '.tabs a, .tabs a b, .tabs a .tab-c { font-size: 10px !important }' });
      // the width of the seven tabs, from the left edge of the strip to the right edge of the last tab; it does not depend on the viewport
      const tabsWidth = await page.locator('nav.tabs').evaluate((nav) => {
        const last = nav.querySelector('li:last-child') as HTMLElement;
        return last.offsetLeft + last.offsetWidth;
      });
      const BODY_PADDING = 32; // 16 px each side under 900 px
      // 5 px more than the tabs need: they fit, and the strip has no arrow
      await page.setViewportSize({ width: tabsWidth + BODY_PADDING + 5, height: 844 });
      await page.waitForFunction((want) => document.querySelector('nav.tabs .tabs-strip')!.clientWidth === want && !document.querySelector('nav.tabs')!.classList.contains('more'), tabsWidth + 5);
      const seen = await stripState(page);
      expect(seen.lastTabBeyondEdge).toBe(false);
      expect(seen.scrollWidth).toBeLessThanOrEqual(seen.clientWidth);
      expect(seen.arrowDrawn).toBe(false);
      // control: 5 px less than the tabs need, and the same page scrolls and draws the arrow
      await page.setViewportSize({ width: tabsWidth + BODY_PADDING - 5, height: 844 });
      await page.waitForFunction((want) => document.querySelector('nav.tabs .tabs-strip')!.clientWidth === want && document.querySelector('nav.tabs')!.classList.contains('more'), tabsWidth - 5);
      const tight = await stripState(page);
      expect(tight.lastTabBeyondEdge).toBe(true);
      expect(tight.scrollWidth).toBeGreaterThan(tight.clientWidth);
      expect(tight.arrowDrawn).toBe(true);
    } finally {
      await close();
    }
  });

  it.each([
    ['390', PHONE, true],
    // whether the seven tabs fit depends on the computer's fonts: the arrow must agree with the strip, whichever way it falls
    ['600', 600, null],
    ['899', 899, null],
    ['900', 900, null],
    ['1100', 1100, null],
    ['1440', WIDE, null],
  ])('at %s px the arrow is drawn exactly when the last tab is out of reach', async (_label, width, overflows) => {
    const { page, close } = await open(width, 844);
    try {
      const seen = await stripState(page);
      if (overflows !== null) expect(seen.lastTabBeyondEdge).toBe(overflows);
      expect(seen.arrowDrawn).toBe(seen.lastTabBeyondEdge);
    } finally {
      await close();
    }
  });

  // a laptop window beside an editor is this wide: the labels broke inside a word ("Ove / rvie / w") when the tabs were squeezed
  it.each([
    [900, null], [1000, null], [1100, null], [WIDE, null],
    [900, 'monospace'], [WIDE, 'monospace'], // a wide face, as on a computer with none of the named ones
  ] as const)('at %d px (face: %s) every tab label is on one line and the last tab can be reached', async (width, face) => {
    const { page, close } = await open(width, 844);
    try {
      if (face !== null) {
        await page.addStyleTag({ content: `.tabs a, .tabs a b, .tabs a .tab-c { font-family: ${face} !important }` });
        await page.setViewportSize({ width: width + 1, height: 844 }); // a resize, so the page measures the strip again
        await page.setViewportSize({ width, height: 844 });
      }
      const lines = await page.locator('nav.tabs [role=tab]').evaluateAll((tabs) => tabs.map((tab) => {
        const range = document.createRange();
        range.selectNodeContents(tab.firstChild!);
        return { label: tab.firstChild!.textContent!.trim(), lines: range.getClientRects().length };
      }));
      expect(lines).toHaveLength(8);
      expect(lines.filter((tab) => tab.label === '' || tab.lines !== 1)).toEqual([]);
      // the page itself never scrolls sideways: a strip that does not fit scrolls inside its own box
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      // the page measures the strip again a moment after a resize, which can make it longer: scroll until the end stays the end
      await expect.poll(async () => {
        await scrollStrip(page, 'end');
        return (await stripState(page)).lastTabBeyondEdge;
      }).toBe(false);
    } finally {
      await close();
    }
  });

  it('the arrow goes at the end of the scroll without moving the tabs, and returns at the start', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      const start = await stripState(page);
      expect(start.arrowDrawn).toBe(true);
      await scrollStrip(page, 'end');
      await arrowIs(page, false);
      const end = await page.locator('nav.tabs .tabs-strip').evaluate((strip) => ({ atEnd: strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1, scrollWidth: strip.scrollWidth }));
      expect(end.atEnd).toBe(true);
      // the arrow takes no room in the strip, so the strip is as wide as it was and the tabs do not jump
      expect(end.scrollWidth).toBe(start.scrollWidth);
      // control: back at the start the arrow returns
      await scrollStrip(page, 'start');
      await arrowIs(page, true);
    } finally {
      await close();
    }
  });

  it('a click on the last tab leaves the strip at its end, with no arrow', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      await page.getByRole('tab', { name: /^Review/ }).click();
      await arrowIs(page, false);
      expect((await stripState(page)).lastTabBeyondEdge).toBe(false);
    } finally {
      await close();
    }
  });

  it('the arrow is a button: a click scrolls the strip, the keyboard works it too, and the strip reaches its last tab (D385)', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      const arrow = page.locator('nav.tabs .tabs-next');
      expect(await arrow.evaluate((el) => el.tagName)).toBe('BUTTON');
      expect(await arrow.getAttribute('aria-label')).toBe('Show more tabs');
      const scrolled = (): Promise<number> => page.locator('nav.tabs .tabs-strip').evaluate((strip) => strip.scrollLeft);
      expect(await scrolled()).toBe(0);
      await arrow.click();
      await page.waitForFunction(() => (document.querySelector('nav.tabs .tabs-strip') as HTMLElement).scrollLeft > 0);
      // the keyboard: focus the button and press Enter, which presses a button on every platform
      const afterClick = await scrolled();
      await arrow.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction((before) => (document.querySelector('nav.tabs .tabs-strip') as HTMLElement).scrollLeft > before, afterClick);
      // a few more presses bring the last tab in view and the arrow goes
      const MOST_PRESSES = 10;
      for (let press = 0; press < MOST_PRESSES && (await stripState(page)).arrowDrawn; press++) await arrow.click();
      await arrowIs(page, false);
      expect((await stripState(page)).lastTabBeyondEdge).toBe(false);
    } finally {
      await close();
    }
  });

  it('the search and the width hold still while the tabs scroll (D385)', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      const search = async () => {
        const found = await box(page, '#q');
        return { x: Math.round(found.x), y: Math.round(found.y) };
      };
      const before = await search();
      await scrollStrip(page, 'end');
      await arrowIs(page, false); // the scroll was done and answered
      expect(await search()).toEqual(before);
      const width = await box(page, '#w');
      await scrollStrip(page, 'start');
      await arrowIs(page, true);
      expect(await box(page, '#w')).toEqual(width);
    } finally {
      await close();
    }
  });

  it('after the window gets narrower the strip shows the open tab (D385)', async () => {
    const { page, close } = await open(WIDE, 844, '#review');
    try {
      await page.setViewportSize({ width: PHONE, height: 844 });
      await page.waitForFunction(() => {
        const open = document.querySelector('nav.tabs a[aria-selected="true"]')!.getBoundingClientRect();
        const strip = document.querySelector('nav.tabs .tabs-strip')!.getBoundingClientRect();
        return open.left >= strip.left - 0.5 && open.right <= strip.right + 0.5;
      });
      expect(await page.locator('nav.tabs a[aria-selected="true"]').getAttribute('href')).toBe('#review');
    } finally {
      await close();
    }
  });

  it('a tap on the right edge of the last tab reaches the tab: at the end of the scroll the arrow is gone (D271 part 17)', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      await scrollStrip(page, 'end');
      await arrowIs(page, false);
      // a point 5 px inside the right edge of the last tab: the arrow button was over it before the end, and is hidden now
      const point = await page.locator('nav.tabs li:last-child a').evaluate((link) => {
        const box = link.getBoundingClientRect();
        const x = box.right - 5;
        const y = box.top + box.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, hitsLink: hit !== null && (hit === link || link.contains(hit)), hitTag: hit?.tagName ?? null };
      });
      expect(point.hitTag).not.toBeNull();
      expect(point.hitsLink).toBe(true);
      expect(await page.getByRole('tab', { name: /^Review/ }).getAttribute('aria-selected')).not.toBe('true');
      await page.mouse.click(point.x, point.y);
      await page.waitForFunction(() => document.querySelector('nav.tabs li:last-child a')!.getAttribute('aria-selected') === 'true');
    } finally {
      await close();
    }
  });

  /** The words, split after a space, a slash or a hyphen, whose letters a text node of `selector` shows on more than one line. */
  const brokenWords = (page: Page, selector: string) =>
    page.evaluate((sel) => {
      const broken: string[] = [];
      for (const el of document.querySelectorAll(sel)) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (const word of (node.textContent ?? '').matchAll(/[^\s/-]+[\s/-]?/g)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) broken.push(word[0]);
          }
        }
      }
      return broken;
    }, selector);

  it.each([
    ['1440', WIDE, HEIGHT],
    ['390', PHONE, 844],
  ])('at %s the Findings cards break no word in their title, route or screen sizes, and no card is wider than the screen', async (_label, width, height) => {
    const { page, close } = await open(width, height, '#findings');
    try {
      const lines = '#findings [data-field="title"], #findings [data-field="where"]';
      // a positive control: a card has the long route of the fixture, so the check below has something to see
      expect(await page.locator('#findings [data-field="where"] code').allInnerTexts()).toContain('/perf/heavy-page');
      expect(await brokenWords(page, lines)).toEqual([]);
      const wide = await page.locator('#findings [data-finding]').evaluateAll((cards) => cards.filter((card) => card.scrollWidth > card.clientWidth).map((card) => card.id));
      expect(wide).toEqual([]);
    } finally {
      await close();
    }
  });

  it.each([
    ['1440', WIDE, HEIGHT],
    ['390', PHONE, 844],
  ])('at %s the route of a row of the Routes, Performance and Network tabs is not broken inside a word', async (_label, width, height) => {
    for (const tab of ['routes', 'performance', 'network']) {
      const { page, close } = await open(width, height, `#${tab}`);
      try {
        // a row of the Routes tab is a card with the route as a link (D336); the clean routes of the Routes and Performance tabs are in a fold, which the check opens
        // a row of the Network tab is a problem (the heavy page), with its route in the Where line
        const rows = tab === 'routes' ? '#routes [data-route-row] a[data-route]' : tab === 'network' ? '#network [data-net-row] [data-part="where"] code' : `#${tab} tbody th`;
        if (tab === 'routes' || tab === 'performance') await page.evaluate((id) => document.querySelectorAll(`#${id} details`).forEach((fold) => { (fold as HTMLDetailsElement).open = true; }), tab);
        // a positive control: the long route is in the tab's rows, so the check below has something to see
        expect(await page.locator(rows).allInnerTexts()).toContain('/perf/heavy-page');
        expect(await brokenWords(page, rows), tab).toEqual([]);
      } finally {
        await close();
      }
    }
  });

  it.each([
    ['1440', WIDE, HEIGHT],
    ['390', PHONE, 844],
  ])('at %s the route cell of the Lighthouse, Flows and Judgments tables is not broken inside a word (D271 part 17)', async (_label, width, height) => {
    for (const [tab, table] of [['performance', 'Lighthouse table'], ['routes', 'User journeys table'], ['review', 'Judgments table']] as const) {
      const { page, close } = await open(width, height, `#${tab}`);
      try {
        const cell = `#${tab} [aria-label="${table}"] tbody td:first-child code`;
        // a positive control: the long route is in the cell, so the check below has something to see
        expect(await page.locator(cell).allInnerTexts(), table).toEqual(['/perf/heavy-page']);
        expect(await brokenWords(page, cell), table).toEqual([]);
      } finally {
        await close();
      }
    }
  });

  // superseded by D320 and D336: a page pass was a line of the old Routes table; a route is now a card whose marks and thumbnails wrap, so what is held is that no card is wider than its box
  it.each([
    ['1440', WIDE, HEIGHT],
    ['390', PHONE, 844],
  ])('at %s no row of the Routes tab is wider than its box, with every fold open', async (_label, width, height) => {
    const { page, close } = await open(width, height, '#routes');
    try {
      await page.evaluate(() => document.querySelectorAll('#routes details').forEach((fold) => { (fold as HTMLDetailsElement).open = true; }));
      const rows = await page.locator('#routes [data-route-row]').evaluateAll((els) => els.map((el) => ({ route: el.getAttribute('data-route-row') ?? '', over: el.scrollWidth - el.clientWidth })));
      expect(rows.length).toBeGreaterThanOrEqual(3); // control: the tab has rows to measure
      expect(rows.filter((row) => row.over > 0)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    } finally {
      await close();
    }
  });
});

/**
 * Task 15: the built page of each reference report, measured. These are the acceptance rule of the redesign (spec 8.8): the first screen
 * holds the verdict and the first fix at 1280 and at 390, on the reports whose extras hold the spec fields, the run facts and the limits
 * (10 tags, a 1000-character summary). A fold test is never loosened: when one fails, the layout in css.ts or theme.ts is what changes.
 */
describe('the first screen of the reference reports', () => {
  const NAMES = ['buggy-shop', 'buggy-shop-pass', 'catch-all'] as const;
  let browser: Browser;
  const servers = new Map<(typeof NAMES)[number], TestServer>();
  beforeAll(async () => {
    browser = await connectBrowser();
    for (const name of NAMES) {
      const { report, extras } = referenceReport(name);
      servers.set(name, await startServer({ dir: await writeReportFixture(await makeTempDir(`sj-rep-ref-${name}-`), report, extras) }));
    }
  });
  afterAll(async () => {
    await browser.close();
    for (const server of servers.values()) await server.close();
  });

  async function open(name: (typeof NAMES)[number], viewport: { width: number; height: number }, hash = '', bypassCSP = false): Promise<Page> {
    const context = await browser.newContext({ viewport, colorScheme: 'light', bypassCSP });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${servers.get(name)!.url}/report.html${hash}`);
    return page;
  }
  const bottomOf = async (page: Page, selector: string): Promise<number> => {
    const found = await page.locator(selector).first().boundingBox();
    if (found === null) throw new Error(`${selector} has no box`);
    return found.y + found.height;
  };
  const colourOf = (page: Page, selector: string): Promise<string> => page.locator(selector).first().evaluate((el) => getComputedStyle(el).color);

  describe.each([[1280, 800], [390, 844]] as const)('at %i x %i', (width, height) => {
    it.each(['buggy-shop', 'catch-all'] as const)('holds the verdict and the first fix (%s)', async (name) => {
      const page = await open(name, { width, height });
      try {
        // the Overview's own verdict: `[data-part="verdict"]` alone first matches the stamp in the header, which is on the first screen by its place
        for (const selector of ['#overview [data-part="verdict"]', '[data-fix]']) expect(await bottomOf(page, selector), selector).toBeLessThanOrEqual(height);
      } finally {
        await page.context().close();
      }
    });
    it('holds the verdict and the secret callout on a green run', async () => {
      const page = await open('buggy-shop-pass', { width, height });
      try {
        expect(await bottomOf(page, '#overview [data-part="verdict"]')).toBeLessThanOrEqual(height);
        expect(await bottomOf(page, '[data-part="secret-callout"]')).toBeLessThanOrEqual(height);
      } finally {
        await page.context().close();
      }
    });
  });

  it('at 390 the first fix stays on the first screen in a wide fallback face', async () => {
    const page = await open('buggy-shop', { width: 390, height: 844 }, '', true);
    try {
      await useWideFace(page);
      expect(await bottomOf(page, '[data-fix]')).toBeLessThanOrEqual(844);
    } finally {
      await page.context().close();
    }
  });

  // every colour a rendered element under `root` paints with: text, background, the four borders, outline, and the fill and stroke of an SVG mark
  const renderedColours = (page: Page, root: string): Promise<string[]> =>
    page.evaluate((selector) => [...document.querySelectorAll(`${selector}, ${selector} *`)].flatMap((el) => {
      if (el.getClientRects().length === 0) return [];
      const s = getComputedStyle(el);
      return [s.color, s.backgroundColor, s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor, s.outlineColor, s.fill, s.stroke];
    }), root);

  it('a green run shows nothing in the must-fix or fail colour', async () => {
    const page = await open('buggy-shop-pass', { width: 1280, height: 800 });
    try {
      const colours = await renderedColours(page, 'body');
      expect(colours.length).toBeGreaterThan(0); // control: the scan saw elements
      expect(colours).not.toContain(rgbOf(THEME.light.must));
      expect(colours).not.toContain(rgbOf(THEME.light.fail));
    } finally {
      await page.context().close();
    }
  });

  it('the same scan on a failing run finds the must-fix and fail colours (control)', async () => {
    const page = await open('buggy-shop', { width: 1280, height: 800 });
    try {
      const colours = await renderedColours(page, 'body');
      expect(colours).toContain(rgbOf(THEME.light.must));
      expect(colours).toContain(rgbOf(THEME.light.fail));
      expect(await colourOf(page, '#overview [data-part="verdict"]')).toBe(rgbOf(THEME.light.fail));
    } finally {
      await page.context().close();
    }
  });

  it.each(TABS)('at 390 the tab %s of the catch-all report does not scroll sideways', async (id) => {
    const page = await open('catch-all', { width: 390, height: 844 }, `#${id}`);
    try {
      expect(await page.locator(`section#${id}`).isVisible()).toBe(true); // control: the tab the hash names is the one measured
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally {
      await page.context().close();
    }
  });

  it('the page the fold tests measure holds the spec fields', async () => {
    const page = await open('buggy-shop', { width: 390, height: 844 });
    try {
      expect(await page.locator('[data-fix]').first().locator('[data-criticality="high"]').isVisible()).toBe(true);
      expect(await page.locator('[data-part="spec-refresh"]').count()).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  // what p6 records, on the built page (the reference report of buggy-shop holds the pinned commit, a dirty tree and an app version).
  // The run details are a panel of the Overview, not a fold, so there is nothing to open (the brief's `summary` click is dropped).
  it.each([[1280, 800], [390, 844]] as const)('at %i wide the dirty mark and the run details show the commit, the app version and the tool version', async (width, height) => {
    const page = await open('buggy-shop', { width, height });
    try {
      expect(await page.locator('[data-part="dirty"]').isVisible()).toBe(true);
      expect(await page.locator('[data-fact="commit"]').textContent()).toContain('0123456');
      expect(await page.locator('[data-fact="app-version"]').textContent()).toContain('1.4.2');
      expect(await page.locator('[data-fact="tool"]').textContent()).toMatch(/smokejumper \d+\.\d+\.\d+/);
    } finally {
      await page.context().close();
    }
  });

  it('the catch-all report says the run was not made in a git repository', async () => {
    const page = await open('catch-all', { width: 1280, height: 800 });
    try {
      expect(await page.locator('[data-fact="git-unknown"]').textContent()).toContain(COPY.run.gitUnknown('not-a-repo'));
      expect(await page.locator('[data-fact="commit"]').count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  it('the dirty mark is not in the must-fix or fail colour', async () => {
    const page = await open('buggy-shop-pass', { width: 1280, height: 800 }); // a green run of a dirty tree
    try {
      expect(await page.locator('[data-part="dirty"]').isVisible()).toBe(true); // control: the mark is on the page
      const colours = await renderedColours(page, '[data-part="dirty"]');
      expect(colours.length).toBeGreaterThan(0); // control: the scan saw the mark
      expect(colours).not.toContain(rgbOf(THEME.light.must));
      expect(colours).not.toContain(rgbOf(THEME.light.fail));
    } finally {
      await page.context().close();
    }
  });
});

// D449 adds lines under the verdict, and the reference reports hold neither a failed rule nor a draft count, so both are added here.
describe('the first screen when the verdict is explained', () => {
  const NAMES = ['buggy-shop', 'catch-all', 'buggy-shop-pass'] as const;
  type Name = (typeof NAMES)[number] | 'two-long' | 'five';
  const OTHERS = ['The total is the sum of the lines', 'A price is never negative', 'The badge counts the items'];
  // two failed statements, each as long as the first screen shows one
  const LONG = ['Each line of the cart shows its quantity, its unit price and its total', 'A removed item is gone from the cart, the badge and the stored session'] as const;
  let browser: Browser;
  const servers = new Map<Name, TestServer>();
  beforeAll(async () => {
    browser = await connectBrowser();
    for (const name of [...NAMES, 'two-long', 'five'] as const) {
      const { report, extras } = referenceReport(name === 'two-long' || name === 'five' ? 'buggy-shop' : name);
      const statements = name === 'two-long' ? LONG : name === 'five' ? [...LONG, ...OTHERS] : [OTHERS[0]!];
      const explained: Report = {
        ...report,
        judgments: [...report.judgments, ...statements.map((invariant) => ({ specId: 'checkout', route: '/checkout', invariant, verdict: 'fail' as const, reason: 'r', evidence: {} }))],
        summary: { ...report.summary, ...(name === 'buggy-shop-pass' ? { draftFailures: { specs: 14, findings: 119, journeys: 12 } } : {}) },
      };
      servers.set(name, await startServer({ dir: await writeReportFixture(await makeTempDir(`sj-rep-explained-${name}-`), explained, extras) }));
    }
  });
  afterAll(async () => {
    await browser.close();
    for (const server of servers.values()) await server.close();
  });

  // `plain`: every text but code in Arial, which has the letter widths of Liberation Sans, the face a Linux computer shows here: wider than Gill Sans
  // on a Mac and narrower than Verdana. `wide`: Verdana. `own`: the page's own list of faces.
  type Face = 'own' | 'plain' | 'wide';
  async function onFirstScreen(name: Name, width: number, height: number, face: Face, below: string): Promise<void> {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', bypassCSP: face !== 'own' });
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      await page.goto(`${servers.get(name)!.url}/report.html`);
      if (face === 'wide') await useWideFace(page);
      if (face === 'plain') await page.addStyleTag({ content: '*{font-family:Arial,"Liberation Sans",sans-serif!important}code{font-family:monospace!important}' });
      expect(await page.locator('#overview [data-field="judgments"]').isVisible()).toBe(true); // control: the line is on the page measured
      expect(await page.locator('#overview [data-field="drafts"]').count()).toBe(name === 'buggy-shop-pass' ? 1 : 0); // control
      const box = await page.locator(below).first().boundingBox();
      expect(box!.y + box!.height, below).toBeLessThanOrEqual(height);
    } finally {
      await context.close();
    }
  }

  it.each([['1280', 1280, 800, 'own'], ['390', 390, 844, 'own'], ['390 in the face of a Linux computer', 390, 844, 'plain'], ['390 in a wide fallback face', 390, 844, 'wide']] as const)('at %s a failing run keeps its first fix', async (_label, width, height, face) => {
    for (const name of ['buggy-shop', 'catch-all'] as const) await onFirstScreen(name, width, height, face, '[data-fix]');
  });

  it.each([['1280', 1280, 800, 'own'], ['390', 390, 844, 'own'], ['390 in the face of a Linux computer', 390, 844, 'plain']] as const)('at %s a green run of drafts keeps the secret callout', async (_label, width, height, face) => {
    await onFirstScreen('buggy-shop-pass', width, height, face, '[data-part="secret-callout"]');
  });

  it.each([['390', 'own'], ['390 in the face of a Linux computer', 'plain'], ['390 in a wide fallback face', 'wide']] as const)('at %s two statements of 70 characters keep the first fix on the first screen', async (_label, face) => {
    expect(LONG.map((s) => s.length)).toEqual([70, 70]); // control: nothing is cut shorter than this
    await onFirstScreen('two-long', 390, 844, face, '[data-fix]');
  });

  it.each([[1280, 800, false], [390, 844, true]] as const)('at %i wide each failed statement is shown and read aloud once, below the first fix only on a phone', async (width, height, phone) => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      await page.goto(`${servers.get('two-long')!.url}/report.html`);
      const overview = page.locator('#overview');
      const [shown, read] = [await overview.innerText(), await overview.ariaSnapshot()];
      const fix = (await page.locator('[data-fix]').first().boundingBox())!;
      expect(fix.y + fix.height, 'the first fix is on the first screen').toBeLessThanOrEqual(height);
      for (const statement of LONG) {
        expect(shown.split(statement), 'shown').toHaveLength(2);
        expect(read.split(statement), 'read aloud').toHaveLength(2);
        const name = (await overview.getByText(statement).filter({ visible: true }).boundingBox())!;
        expect(name.y > fix.y, statement).toBe(phone);
      }
    } finally {
      await context.close();
    }
  });

  // the fold adds to the line of the names, and another computer's letters are wider
  it.each([['1280 in the face of a Linux computer', 1280, 800, 'plain'], ['1280 in a wide fallback face', 1280, 800, 'wide'], ['390 in the face of a Linux computer', 390, 844, 'plain'], ['390 in a wide fallback face', 390, 844, 'wide']] as const)('at %s the fold keeps the first fix on the first screen', async (_label, width, height, face) => {
    await onFirstScreen('five', width, height, face, '[data-fix]');
  });

  it.each([[1280, 800, false], [390, 844, true]] as const)('at %i wide a closed fold beside the two names holds the others, and the first fix stays on the first screen', async (width, height, phone) => {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light' });
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      await page.goto(`${servers.get('five')!.url}/report.html`);
      const fix = (await page.locator('[data-fix]').first().boundingBox())!;
      expect(fix.y + fix.height, 'the first fix is on the first screen').toBeLessThanOrEqual(height);
      const fold = page.locator('#overview [data-part="more-rules"]').filter({ visible: true });
      expect(await fold.count()).toBe(1); // the page holds it twice, and one is shown
      // measured before the click, which may scroll the page
      expect((await fold.boundingBox())!.y > fix.y).toBe(phone);
      const overview = page.locator('#overview');
      for (const statement of OTHERS) expect(await overview.innerText(), 'closed').not.toContain(statement);
      await fold.locator('summary').click();
      const shown = await overview.innerText();
      for (const statement of OTHERS) expect(shown.split(statement), statement).toHaveLength(2);
    } finally {
      await context.close();
    }
  });
});

describe('the report of a real crawl in a browser', () => {
  let browser: Browser;
  let site: TestServer;
  let reportServer: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    site = await startServer({ routes: { '/': respond.html(cleanPage('<a href="/a">A</a>')), '/a': respond.html(cleanPage('<p>Nothing wrong here.</p>')) } });
    const cwd = await tempProject();
    const crawled = await runCli(['crawl', `${site.url}/`, '--viewports', '1440'], { cwd });
    expect(crawled.code, crawled.stderr).toBe(0);
    reportServer = await startServer({ dir: (await latestRun(cwd)).dir });
  });
  afterAll(async () => {
    await browser.close();
    await site?.close();
    await reportServer?.close();
  });

  it('a real crawl writes a page with its network numbers', async () => {
    const context = await browser.newContext({ viewport: { width: WIDE, height: HEIGHT }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    try {
      await page.goto(`${reportServer.url}/report.html`);
      await page.getByRole('tab', { name: /^Network/ }).click();
      expect(await page.evaluate(() => [...document.querySelectorAll('section.tab')].filter((s) => !(s as HTMLElement).hidden).map((s) => s.id))).toEqual(['network']);
      // a clean crawl has no problem to list: the tab says so, and gives the totals of the two page passes it read
      expect(await page.locator('#network [data-net-row]').count()).toBe(0);
      expect(await page.locator('#network [data-part="network-clear"]').count()).toBe(1);
      const totals = await page.locator('#network [data-part="network-totals"]').innerText();
      expect(totals).toMatch(/^2 checks made \d+ requests and moved \d+(\.\d)? (KB|MB)\.$/);
    } finally {
      await context.close();
    }
  });
});
