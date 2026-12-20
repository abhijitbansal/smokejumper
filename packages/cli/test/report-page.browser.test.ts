import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Finding, Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { latestRun, page as cleanPage, runCli, tempProject } from './helpers';
import { FAVICON_HREF, THEME, type ReportExtras } from '@smokejumper/report';
import { passReport, sheetExtras, sheetReport, writeReportFixture } from './report-fixture';

// The colours are the light tokens of the theme (Task 8): the page holds none of its own. The tabs still use the 0.2 names, which map to
// tokens: ground to bg, hair to line, track to surface, band to line, band-edge to muted, crit to must (three different colours for the
// strip, its band and the band's edge). Task 9 renames them and rewrites these tests for the new page; the colour tests (ink on white, the
// band and its edge, the green run with nothing red) are replaced by the browser colour tests of Task 15, so these are superseded by D320.
// They are kept until then on purpose, as a guard that the interim 0.2 page takes every colour from THEME.
const rgbOf = (hex: string): string => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;
const INK = rgbOf(THEME.light.ink);
const GROUND = rgbOf(THEME.light.bg);
const CRITICAL_RED = rgbOf(THEME.light.must);
const BAND = rgbOf(THEME.light.line);
const BAND_EDGE = rgbOf(THEME.light.muted);
const WIDE = 1440;
const HEIGHT = 900;
const PHONE_HEIGHT = 667;
const GATING_COLUMN = 600;
const RIGHT_MARGIN_MAX = 60;
const TABS = ['overview', 'findings', 'routes', 'performance', 'network', 'anomalies', 'review'] as const;

describe('the shell of report.html in a browser', () => {
  let browser: Browser;
  let failServer: TestServer;
  let passServer: TestServer;
  /** The failing report with its findings in the opposite order, so report order is not level order. */
  let shuffledServer: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    failServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-fail-')) });
    const failing = sheetReport();
    shuffledServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-shuffled-'), { ...failing, findings: [...failing.findings].reverse() }) });
    passServer = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-page-pass-'), passReport()) });
  });
  afterAll(async () => {
    await browser.close();
    await failServer?.close();
    await passServer?.close();
    await shuffledServer?.close();
  });

  async function open(server: TestServer, width: number, options: { javaScriptEnabled?: boolean; bypassCSP?: boolean; hash?: string; height?: number; colorScheme?: 'light' | 'dark' } = {}): Promise<{ page: Page; close(): Promise<void> }> {
    const { hash = '', height = 900, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', ...contextOptions });
    await blockNonLoopback(context);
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

  it('in dark mode the verdict and the AI mark of the legend take the dark values of the theme', async () => {
    const { page, close } = await open(failServer, WIDE, { colorScheme: 'dark' });
    try {
      expect(await colourOf(page, '[data-part="verdict"]')).toBe(rgbOf(THEME.dark.fail));
      expect(await colourOf(page, '[data-part="legend"] .lg-ai')).toBe(rgbOf(THEME.dark.ai));
    } finally {
      await close();
    }
  });

  it('the legend shows each level with its word, and at 375 the short line takes the place of the long one', async () => {
    const wide = await open(failServer, WIDE);
    try {
      expect(await wide.page.locator('[data-part="legend"] [data-level]').evaluateAll((els) => els.map((el) => el.getAttribute('data-level')))).toEqual(['must', 'should', 'look', 'ignored']);
      expect(await wide.page.locator('[data-part="legend"] .lg-line').first().isVisible()).toBe(true);
      expect(await wide.page.locator('[data-part="legend"] .lg-short').first().isVisible()).toBe(false);
    } finally {
      await wide.close();
    }
    const phone = await open(failServer, 375);
    try {
      expect(await phone.page.locator('[data-part="legend"] .lg-line').first().isVisible()).toBe(false);
      expect(await phone.page.locator('[data-part="legend"] .lg-short').first().isVisible()).toBe(true);
    } finally {
      await phone.close();
    }
  });

  it('an image from data: loads under the policy, and one from https: is refused', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      const result = await page.evaluate(
        (src) =>
          new Promise<{ width: number; blocked: string[] }>((done) => {
            const blocked: string[] = [];
            document.addEventListener('securitypolicyviolation', (e) => blocked.push(e.blockedURI));
            const ok = new Image();
            const no = new Image();
            ok.onload = () => {
              no.onerror = () => done({ width: ok.naturalWidth, blocked });
              no.src = 'https://example.invalid/x.png';
            };
            ok.src = src;
            document.body.append(ok, no);
          }),
        FAVICON_HREF,
      );
      expect(result.blocked).toEqual([expect.stringMatching(/^https:/)]);
      expect(result.width).toBeGreaterThan(0);
    } finally {
      await close();
    }
  });

  it('with scripts off every section is visible and the tab links are an index', async () => {
    const { page, close } = await open(failServer, WIDE, { javaScriptEnabled: false });
    try {
      const sections = page.locator('section.tab');
      expect(await sections.count()).toBe(7);
      for (let i = 0; i < 7; i++) {
        const height = (await sections.nth(i).boundingBox())?.height ?? 0;
        expect(height, `section ${i}`).toBeGreaterThan(0);
      }
      await page.getByRole('link', { name: /^Routes/ }).click();
      expect(new URL(page.url()).hash).toBe('#routes');
      // the search and width controls need the script, so they are not shown
      expect(await page.locator('#q').isVisible()).toBe(false);
      expect(await page.locator('#w').isVisible()).toBe(false);
    } finally {
      await close();
    }
  });

  it('with scripts on the tools are shown and the tab bar is a tab list', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      expect(await page.locator('#q').isVisible()).toBe(true);
      expect(await page.locator('#w').isVisible()).toBe(true);
      expect(await page.locator('html.js').count()).toBe(1);
      expect(await page.getByRole('tablist').count()).toBe(1);
      expect(await page.getByRole('tab').count()).toBe(7);
      expect(await page.getByRole('tabpanel').count()).toBe(1); // hidden panels are not in the accessibility tree
      expect(await page.locator('.tab-title').first().isVisible()).toBe(false);
    } finally {
      await close();
    }
  });

  it('a click on a tab shows its section and hides the others', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      expect(await visibleTabs(page)).toEqual(['overview']); // control: the first tab is the one open on load
      const scrollBefore = await page.evaluate(() => window.scrollY);
      await tabLink(page, 'Findings').click();
      expect(await visibleTabs(page)).toEqual(['findings']);
      expect(await page.locator('#findings').isVisible()).toBe(true);
      expect(await page.locator('#overview').isVisible()).toBe(false);
      expect(await tabLink(page, 'Findings').getAttribute('aria-selected')).toBe('true');
      expect(await tabLink(page, 'Overview').getAttribute('aria-selected')).toBe('false');
      expect(await page.evaluate(() => location.hash)).toBe('#findings');
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    } finally {
      await close();
    }
  });

  it('the arrow keys, Home and End move between tabs', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      await tabLink(page, 'Overview').focus();
      await page.keyboard.press('ArrowRight');
      expect(await activeTabId(page)).toBe('tab-findings');
      expect(await visibleTabs(page)).toEqual(['findings']);
      await page.keyboard.press('Home');
      expect(await visibleTabs(page)).toEqual(['overview']);
      await page.keyboard.press('ArrowLeft');
      expect(await visibleTabs(page)).toEqual(['review']);
      expect(await activeTabId(page)).toBe('tab-review');
      await page.keyboard.press('End');
      expect(await visibleTabs(page)).toEqual(['review']);
      await page.keyboard.press('ArrowRight');
      expect(await visibleTabs(page)).toEqual(['overview']);
      expect(await activeTabId(page)).toBe('tab-overview');
      // roving tabindex: only the selected tab is in the tab order
      expect(await page.evaluate(() => [...document.querySelectorAll('[role="tab"]')].map((t) => (t as HTMLElement).tabIndex))).toEqual([0, -1, -1, -1, -1, -1, -1]);
    } finally {
      await close();
    }
  });

  it.each([
    ['#routes', ['routes']],
    ['', ['overview']],
    ['#nope', ['overview']],
    ['#__proto__', ['overview']],
    ['#findings?sev=bogus&dir=sideways', ['findings']],
  ])('a hash in the address (%s) shows %j on load', async (hash, shown) => {
    const { page, close } = await open(failServer, WIDE, { hash });
    try {
      expect(await visibleTabs(page)).toEqual(shown);
    } finally {
      await close();
    }
  });

  it('a hash that names an element opens the tab that holds it and scrolls to it', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      const target = await page.evaluate(() => document.querySelector('#findings tr[id]')?.id ?? '');
      expect(target).not.toBe('');
      await page.evaluate((id) => { location.hash = id; }, target);
      await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
      expect(await visibleTabs(page)).toEqual(['findings']);
      const inView = await page.evaluate((id) => {
        const box = document.getElementById(id)!.getBoundingClientRect();
        return box.bottom > 0 && box.top < window.innerHeight;
      }, target);
      expect(inView).toBe(true);
    } finally {
      await close();
    }
  });

  it.each([
    ['an attribute break', '#"><img src=x onerror=alert(1)>', false],
    ['a script end in a search', '#findings?q=</script><script>alert(1)</script>', true],
  ])('a hostile hash changes nothing (%s)', async (_label, hash, searched) => {
    const baseline = await open(failServer, WIDE);
    const counts = await baseline.page.evaluate(() => ({ images: document.images.length, scripts: document.scripts.length }));
    await baseline.close();
    const survey = (page: Page) => page.evaluate(() => ({ images: document.images.length, scripts: document.scripts.length }));
    const expectInert = async (page: Page, dialogs: string[]): Promise<void> => {
      expect(dialogs).toEqual([]);
      expect(await survey(page)).toEqual(counts);
      if (searched) {
        expect(await page.locator('#q').inputValue()).toBe('</script><script>alert(1)</script>');
        expect(await visibleTabs(page)).toEqual(['findings']);
      } else {
        expect(await visibleTabs(page)).toEqual(['overview']);
      }
    };
    const context = await browser.newContext({ viewport: { width: WIDE, height: 900 }, colorScheme: 'light' });
    await blockNonLoopback(context);
    try {
      // typed into the address before the page loads
      const loaded = await context.newPage();
      const loadedDialogs: string[] = [];
      loaded.on('dialog', (d) => { loadedDialogs.push(d.message()); void d.dismiss(); });
      await loaded.goto(`${failServer.url}/report.html${hash}`);
      await expectInert(loaded, loadedDialogs);
      // set after the page has loaded, as a link or the address bar does (a hashchange)
      const changed = await context.newPage();
      const changedDialogs: string[] = [];
      changed.on('dialog', (d) => { changedDialogs.push(d.message()); void d.dismiss(); });
      await changed.goto(`${failServer.url}/report.html`);
      // the page's own listener was added first, so it has run when this one resolves
      await changed.evaluate((h) => new Promise<void>((resolve) => {
        window.addEventListener('hashchange', () => resolve(), { once: true });
        location.hash = h;
      }), hash);
      await expectInert(changed, changedDialogs);
    } finally {
      await context.close();
    }
  });

  it('typing in the search selects Findings and writes the search to the hash', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      await page.locator('#q').fill('image-alt');
      expect(await visibleTabs(page)).toEqual(['findings']);
      expect(await page.evaluate(() => location.hash)).toBe('#findings?q=image-alt');
      // a reload restores the search box from the address
      await page.reload();
      expect(await page.locator('#q').inputValue()).toBe('image-alt');
      // control: a page with a plain hash has an empty box
      await page.goto(`${failServer.url}/report.html#findings`);
      expect(await page.locator('#q').inputValue()).toBe('');
    } finally {
      await close();
    }
  });

  it('the width select hides the elements of other widths', async () => {
    // the rows of the Vitals panel carry a data-w: the first elements of the page that the width select acts on
    const { page, close } = await open(failServer, WIDE, { hash: '#performance' });
    try {
      const row = (width: string) => page.locator(`#performance tr[data-w="${width}"]`);
      expect(await row('375').isVisible()).toBe(true);
      expect(await row('1440').isVisible()).toBe(true);
      await page.locator('#w').selectOption('375');
      expect(await row('375').isVisible()).toBe(true);
      expect(await row('1440').isVisible()).toBe(false);
      expect(await page.evaluate(() => location.hash)).toBe('#performance?w=375');
      await page.locator('#w').selectOption('');
      expect(await row('375').isVisible()).toBe(true);
      expect(await row('1440').isVisible()).toBe(true);
      expect(await page.evaluate(() => location.hash)).toBe('#performance');
    } finally {
      await close();
    }
  });

  it('the width select filters the vitals rows', async () => {
    const { page, close } = await open(failServer, WIDE, { hash: '#performance' });
    try {
      const shownWidths = (): Promise<string[]> =>
        page.evaluate(() => [...document.querySelectorAll('#performance tr[data-w]')].filter((r) => !(r as HTMLElement).hidden).map((r) => r.getAttribute('data-w') ?? ''));
      expect(await shownWidths()).toEqual(['375', '1440']); // control: a pass at each width has its row
      await page.locator('#w').selectOption('375');
      expect(await shownWidths()).toEqual(['375']);
      await page.locator('#w').selectOption('1440');
      expect(await shownWidths()).toEqual(['1440']);
    } finally {
      await close();
    }
  });

  it('a width the select does not have is ignored, and one it has is selected', async () => {
    const selected = (page: Page) => page.locator('#w').evaluate((el) => { const s = el as HTMLSelectElement; return { value: s.value, text: s.selectedOptions[0]?.textContent ?? null }; });
    const unknown = await open(failServer, WIDE, { hash: '#overview?w=999' });
    try {
      // an empty box would also read '': the oracle is that "All widths" is the option shown
      expect(await selected(unknown.page)).toEqual({ value: '', text: 'All widths' });
    } finally {
      await unknown.close();
    }
    // control: a width the select has is selected, so the script read the address
    const known = await open(failServer, WIDE, { hash: '#overview?w=375' });
    try {
      expect(await selected(known.page)).toEqual({ value: '375', text: '375 px' });
    } finally {
      await known.close();
    }
  });

  it('print shows every section', async () => {
    const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
    try {
      expect(await visibleTabs(page)).toEqual(['findings']); // control: on screen one section is open
      await page.emulateMedia({ media: 'print' });
      const heights = await page.evaluate(() => [...document.querySelectorAll('section.tab')].map((s) => s.getBoundingClientRect().height));
      expect(heights).toHaveLength(7);
      for (const [i, height] of heights.entries()) expect(height, `section ${i}`).toBeGreaterThan(0);
      // each stacked section keeps its title, which tells them apart on paper (the screen hides it: the tab bar names it)
      const titles = await page.evaluate(() => [...document.querySelectorAll('.tab-title')].map((t) => t.getBoundingClientRect().height));
      expect(titles).toHaveLength(7);
      for (const height of titles) expect(height).toBeGreaterThan(0);
    } finally {
      await close();
    }
  });

  it.each(TABS)('at 375 the tab %s does not make the document scroll sideways', async (id) => {
    const { page, close } = await open(failServer, 375, { hash: `#${id}` });
    try {
      expect(await visibleTabs(page)).toEqual([id]);
      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    } finally {
      await close();
    }
  });

  it('the first viewport holds the gating results beside the page metrics', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      const gating = await box(page, '#overview section[aria-labelledby="h-gating-results"]');
      const metrics = await box(page, '#overview section[aria-labelledby="h-page-metrics"]');
      expect(Math.abs(gating.width - GATING_COLUMN)).toBeLessThanOrEqual(1);
      expect(metrics.x).toBeGreaterThanOrEqual(gating.x + gating.width);
      expect(metrics.y).toBeLessThanOrEqual(gating.y + 1);
      const firstGating = await box(page, '#overview table.g tbody tr');
      const firstMetrics = await box(page, '#overview table.m tbody tr');
      expect(firstGating.y + firstGating.height).toBeLessThanOrEqual(HEIGHT);
      expect(firstMetrics.y + firstMetrics.height).toBeLessThanOrEqual(HEIGHT);
      // the metrics fit their column: the table does not scroll inside its box at the width the design is drawn for
      const sizes = await page.getByRole('region', { name: 'Page metrics table' }).evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
    } finally {
      await close();
    }
  });

  it('a green run with advisory findings shows nothing red', async () => {
    const redElements = async (server: TestServer, tab: string): Promise<string[]> => {
      const { page, close } = await open(server, WIDE, { hash: `#${tab}` });
      try {
        return await page.evaluate((red) => {
          const found: string[] = [];
          for (const el of document.querySelectorAll('body, body *')) {
            const s = getComputedStyle(el);
            const colours = [s.color, s.backgroundColor, s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor, s.outlineColor];
            if (colours.includes(red)) found.push(`${el.tagName.toLowerCase()}.${String(el.className)}`);
          }
          return found;
        }, CRITICAL_RED);
      } finally {
        await close();
      }
    };
    for (const tab of TABS) expect(await redElements(passServer, tab), `PASS fixture, ${tab}`).toEqual([]);
    // control: the failing fixture has red on its Overview, so the scan above can see it
    expect((await redElements(failServer, 'overview')).length).toBeGreaterThanOrEqual(1);
  });

  it('at 375 the first gating result is on the first screen', async () => {
    const { page, close } = await open(failServer, 375, { height: PHONE_HEIGHT });
    try {
      const row = page.locator('#overview table.g tbody tr').first();
      expect(await row.textContent()).toContain('image-alt');
      const found = await row.boundingBox();
      expect(found).not.toBeNull();
      expect(found!.y).toBeGreaterThanOrEqual(0);
      expect(found!.y + found!.height).toBeLessThanOrEqual(PHONE_HEIGHT);
    } finally {
      await close();
    }
  });

  // A Linux runner has none of the faces the page names and draws a wider fallback: the search box, the heading and the
  // message of the row then wrap onto more lines (CI measured the row ending at 691 of 667). Verdana is about that wide
  // on a computer that has it; where it is missing too, the fallback itself is the wide face.
  it('at 375 the first gating result stays on the first screen in a wide fallback face', async () => {
    const { page, close } = await open(failServer, 375, { height: PHONE_HEIGHT, bypassCSP: true });
    try {
      await page.addStyleTag({ content: '*{font-family:Verdana,"DejaVu Sans",sans-serif!important}' });
      const found = await page.locator('#overview table.g tbody tr').first().boundingBox();
      expect(found).not.toBeNull();
      expect(found!.y + found!.height).toBeLessThanOrEqual(PHONE_HEIGHT);
      // the search and the width share one line under the tabs, whatever the face
      const search = await box(page, '#q');
      const width = await box(page, '#w');
      expect(width.y).toBeLessThan(search.y + search.height);
      expect(width.x).toBeGreaterThanOrEqual(search.x + search.width);
    } finally {
      await close();
    }
  });

  it('Show them opens Findings', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      expect(await visibleTabs(page)).toEqual(['overview']);
      await page.locator('#overview a[data-gate="advisory"]').click();
      // the script reads the address on hashchange, after the click returns
      await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
      expect(await visibleTabs(page)).toEqual(['findings']);
      // a link to a route does the same
      await page.goto(`${failServer.url}/report.html`);
      await page.locator('#overview a[data-route="/shop/route-1"]').click();
      await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
      expect(await visibleTabs(page)).toEqual(['findings']);
    } finally {
      await close();
    }
  });

  describe('the Findings tab', () => {
    const ROWS = 10; // the failing fixture: 5 gating, 1 baseline, 1 suppressed (each at 375, 768 and 1440) and 3 advisory perf findings (at 1440 only)
    /** The ids of the rows the page shows, in the order it shows them. */
    const shownIds = (page: Page): Promise<string[]> =>
      page.evaluate(() => [...document.querySelectorAll('#findings tbody tr')].filter((r) => !(r as HTMLElement).hidden).map((r) => r.id));
    /** The route of each shown row: the text of its second cell. */
    const shownRoutes = (page: Page): Promise<string[]> =>
      page.evaluate(() => [...document.querySelectorAll('#findings tbody tr')].filter((r) => !(r as HTMLElement).hidden).map((r) => r.children[1]?.textContent ?? ''));
    const status = (page: Page): Promise<string> => page.locator('#f-status').innerText();
    const hashOf = (page: Page): Promise<string> => page.evaluate(() => location.hash);
    const paramOf = async (page: Page, key: string): Promise<string | null> => new URLSearchParams((await hashOf(page)).split('?')[1] ?? '').get(key);

    it('suppressed rows are hidden until the toggle', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await status(page)).toBe('Showing 9 of 10 rows');
        await page.locator('#f-sup').check();
        expect(await shownIds(page)).toHaveLength(ROWS);
        expect(await status(page)).toBe('Showing 10 of 10 rows');
        expect(await paramOf(page, 'sup')).toBe('1');
        await page.locator('#f-sup').uncheck();
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await hashOf(page)).toBe('#findings');
      } finally {
        await close();
      }
    });

    /** What the page's own data block says of each row: the oracle of the filters, read apart from the script. */
    const dataOf = (page: Page): Promise<Array<{ id: string; level: string; cat: string }>> =>
      page.evaluate(() => JSON.parse(document.getElementById('sj-findings')!.textContent!));
    const shownLevels = async (page: Page): Promise<string[]> => {
      const data = await dataOf(page);
      return (await shownIds(page)).map((id) => data.find((d) => `finding-${d.id}` === id)!.level);
    };

    it('an old link with gate=gating shows only the must-fix findings', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?gate=gating' });
      try {
        expect(await shownLevels(page)).toEqual(Array(5).fill('must'));
        expect(await status(page)).toBe('Showing 5 of 10 rows');
      } finally {
        await close();
      }
    });

    it('an old link with gate=advisory shows the rows that are not must fix, the ignored one hidden', async () => {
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

    it('level= narrows the rows, and the status line names it with a Clear link that restores them', async () => {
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

    it('cat= narrows the rows and is named in the status line; a category the page does not know is ignored', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?cat=performance' });
      try {
        const data = await dataOf(page);
        // the same rows as the data block names, whatever order the sort puts them in
        expect([...(await shownIds(page))].sort()).toEqual(data.filter((d) => d.cat === 'performance').map((d) => `finding-${d.id}`).sort());
        expect((await shownIds(page)).length).toBe(3);
        expect(await status(page)).toBe('Showing 3 of 10 rows. Filtered by category Performance. Clear');
        await page.goto(`${failServer.url}/report.html#findings?cat=bogus&level=bogus`);
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await status(page)).toBe('Showing 9 of 10 rows');
      } finally {
        await close();
      }
    });

    // On the shuffled report the rows come in the opposite of level order, so a level sort moves them and report order does not look like one.
    const RANK = ['must', 'should', 'look', 'ignored'];
    const ranks = (levels: string[]): number[] => levels.map((l) => RANK.indexOf(l));
    const ascending = (values: number[]): number[] => [...values].sort((a, b) => a - b);
    const reportedRanks = async (page: Page): Promise<number[]> => ranks((await dataOf(page)).map((d) => d.level));

    it.each(['flag', 'level'])('sort=%s sorts the level column, must fix first, though the report lists them last', async (key) => {
      const { page, close } = await open(shuffledServer, WIDE, { hash: `#findings?sup=1&sort=${key}` });
      try {
        // control: the report is not in level order, so the order below was made by the sort
        const reported = await reportedRanks(page);
        expect(reported).not.toEqual(ascending(reported));
        expect(await page.locator('#findings th[data-sort="flag"]').getAttribute('aria-sort')).toBe('ascending');
        const shown = ranks(await shownLevels(page));
        expect(shown).toHaveLength(ROWS);
        expect(shown).toEqual(ascending(shown));
        expect(shown[0]).toBe(0);
      } finally {
        await close();
      }
    });

    it('with no sort key the rows are in level order and the Flag head says so; a click reverses them', async () => {
      const { page, close } = await open(shuffledServer, WIDE, { hash: '#findings?sup=1' });
      try {
        const reported = await reportedRanks(page);
        expect(reported).not.toEqual(ascending(reported)); // control, as above
        const head = page.locator('#findings th[data-sort="flag"]');
        const shown = ranks(await shownLevels(page));
        expect(shown).toEqual(ascending(shown));
        expect(await head.getAttribute('aria-sort')).toBe('ascending');
        // the first click is on the sort in force: it reverses it, and the address then names it
        await head.getByRole('button').click();
        const reversed = ranks(await shownLevels(page));
        expect(reversed).toEqual(ascending(reversed).reverse());
        expect(await head.getAttribute('aria-sort')).toBe('descending');
        expect(await paramOf(page, 'sort')).toBe('level');
        expect(await paramOf(page, 'dir')).toBe('desc');
      } finally {
        await close();
      }
    });

    it('with scripts off every row is shown, the suppressed one too, and the controls are not', async () => {
      const { page, close } = await open(failServer, WIDE, { javaScriptEnabled: false, hash: '#findings' });
      try {
        const rows = page.locator('#findings tbody tr');
        expect(await rows.count()).toBe(ROWS);
        for (let i = 0; i < ROWS; i++) expect(await rows.nth(i).isVisible(), `row ${i}`).toBe(true);
        expect(await page.locator('#f-route').isVisible()).toBe(false);
      } finally {
        await close();
      }
    });

    it('the search narrows the rows and the count', async () => {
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
    ] as const)('the select %s set to %s narrows the rows', async (selector, value, key, rows) => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        await page.locator(selector).selectOption(value);
        expect(await shownIds(page)).toHaveLength(rows);
        expect(await status(page)).toBe(`Showing ${rows} of 10 rows`);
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
        expect(await shownRoutes(page)).toEqual(['/shop/route-1', '/shop/route-3']);
        await page.locator('#f-clear').click();
        expect(await shownIds(page)).toHaveLength(ROWS - 1);
        expect(await hashOf(page)).toBe('#findings');
        expect(await page.locator('#f-sev').inputValue()).toBe('');
      } finally {
        await close();
      }
    });

    it('a click on the Route head sorts by route, a second click reverses', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings' });
      try {
        const head = page.locator('#findings th[data-sort="route"]');
        // route-1 has its gating finding and the three advisory perf findings
        const ascending = ['/shop/route-1', '/shop/route-1', '/shop/route-1', '/shop/route-1', '/shop/route-2', '/shop/route-3', '/shop/route-4', '/shop/route-5', '/shop/route-6'];
        // control: the report order is not route order, so the sort below moved the rows
        expect(await shownRoutes(page)).not.toEqual(ascending);
        await head.getByRole('button', { name: 'Route' }).click();
        expect(await shownRoutes(page)).toEqual(ascending);
        expect(await head.getAttribute('aria-sort')).toBe('ascending');
        await head.getByRole('button', { name: 'Route' }).click();
        expect(await shownRoutes(page)).toEqual([...ascending].reverse());
        expect(await head.getAttribute('aria-sort')).toBe('descending');
        expect(await hashOf(page)).toBe('#findings?sort=route&dir=desc');
        // the other heads carry no aria-sort
        expect(await page.locator('#findings th[aria-sort]').count()).toBe(1);
      } finally {
        await close();
      }
    });

    it('a hash restores the filters and the controls', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#findings?sev=medium&sort=route&dir=desc' });
      try {
        expect(await shownRoutes(page)).toEqual(['/shop/route-5', '/shop/route-4', '/shop/route-1']);
        expect(await page.locator('#f-sev').inputValue()).toBe('medium');
        expect(await page.locator('#findings th[data-sort="route"]').getAttribute('aria-sort')).toBe('descending');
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

    it('Show them on the Overview opens the advisory rows', async () => {
      const { page, close } = await open(failServer, WIDE);
      try {
        await page.locator('#overview a[data-gate="advisory"]').click();
        await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
        expect(await visibleTabs(page)).toEqual(['findings']);
        expect(await page.locator('#f-gate').inputValue()).toBe('advisory');
        expect(await shownIds(page)).toHaveLength(4);
      } finally {
        await close();
      }
    });

    it('a route on the Overview opens the rows of that route only, and clears the other filters', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#overview?sev=high' });
      try {
        await page.locator('#overview a[data-route="/shop/route-1"]').click();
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

      it('a click on it in the Routes tab shows no row, with the route chosen and a sentence that says why', async () => {
        const { page, close } = await open(cleanServer, WIDE, { hash: '#routes' });
        try {
          await page.locator(`#routes a[data-route="${CLEAN}"]`).click();
          await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
          expect(await shownIds(page)).toEqual([]);
          expect(await selectedRoute(page)).toBe(CLEAN);
          expect(await status(page)).toBe(`Showing 0 of 10 rows. No finding is on ${CLEAN}.`);
          expect(await hashOf(page)).toBe('#findings?route=%2Fshop%2Fclean');
          // control: a route that has findings still shows its rows from the same page
          await page.locator('#f-route').selectOption('/shop/route-1');
          expect((await shownIds(page)).length).toBeGreaterThan(0);
          expect(await status(page)).not.toContain('No finding is on');
        } finally {
          await close();
        }
      });

      it('the address keeps the view: the same hash opens the same empty table, and Clear filters brings the rows back', async () => {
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
        for (let i = 0; i < 7; i++) {
          await page.keyboard.press('Tab');
          reached.push(await activeTabId(page));
          outlines.push(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle));
        }
        expect(reached).toEqual(['w', 'f-route', 'f-sev', 'f-check', 'f-gate', 'f-sup', 'f-clear']);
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
        expect(box === null ? null : { width: box.width, height: box.height }).toEqual({ width: 120, height: 80 });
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
        const shown = await page.evaluate(() => [...document.querySelectorAll('#findings tbody tr')].filter((r) => !(r as HTMLElement).hidden).map((r) => r.children[1]?.textContent ?? ''));
        expect(shown.length).toBeGreaterThan(0);
        for (const route of shown) expect(route).toContain('/shop/route-1');
        // control: the report has rows of other routes, so the filter left them out
        expect(await page.locator('#findings tbody tr').count()).toBeGreaterThan(shown.length);
        expect(await page.evaluate(() => location.hash)).toBe('#findings?route=%2Fshop%2Froute-1');
      } finally {
        await close();
      }
    });

    it('the width select hides the passes and thumbnails of other widths', async () => {
      const { page, close } = await open(failServer, WIDE, { hash: '#routes' });
      try {
        expect(await drawnAt(page, '1440')).toBeGreaterThan(0); // control: with All widths a 1440 element is drawn
        expect(await drawnAt(page, '375')).toBeGreaterThan(0);
        await page.locator('#w').selectOption('375');
        expect(await drawnAt(page, '1440')).toBe(0);
        expect(await drawnAt(page, '375')).toBeGreaterThan(0);
        // the pass lines and the thumbnails are both among the hidden (a locator that matches nothing is also "not visible", so count first)
        for (const selector of ['#routes span.pass[data-w="1440"]', '#routes a.thumb[data-w="1440"]']) {
          expect(await page.locator(selector).count(), selector).toBeGreaterThan(0);
          expect(await page.locator(selector).first().isVisible(), selector).toBe(false);
        }
        // control: the width that was chosen still shows both
        for (const selector of ['#routes span.pass[data-w="375"]', '#routes a.thumb[data-w="375"]']) expect(await page.locator(selector).first().isVisible(), selector).toBe(true);
      } finally {
        await close();
      }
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

/** The finish review of the Overview (2026-12-14): the shape of the bands, the quiet rows, the phone layout and the faces. */
describe('the Overview of report.html after the finish review', () => {
  const MUTED = rgbOf(THEME.light.muted); // --muted
  const TRACK = rgbOf(THEME.light.surface); // --track
  const STRIP = 12;
  const MARKER = 20;
  const PHONE = 390;
  const ONE_LINE_ROW = 45;
  const PASS_LINE_MAX = 32;
  const PHONE_ROUTE_MIN = 100; // px: about 12 characters of the route a line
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

  it('a band is a 12 px strip with a 20 px marker, centred in its cell whatever the height of the row', async () => {
    const { page, close } = await open(WIDE);
    try {
      const cells = await page.locator('#overview .m td.b:not(:empty)').evaluateAll((tds) =>
        tds.map((td) => {
          const cell = td.getBoundingClientRect();
          const fill = td.querySelector('i')!.getBoundingClientRect();
          const mark = td.querySelector('b')!.getBoundingClientRect();
          const track = getComputedStyle(td, '::before');
          return { cell: cell.height, fill: fill.height, mark: mark.height, fillMid: fill.top + fill.height / 2 - (cell.top + cell.height / 2), markMid: mark.top + mark.height / 2 - (cell.top + cell.height / 2), track: track.height, trackFill: track.backgroundColor };
        }),
      );
      expect(cells.length).toBeGreaterThanOrEqual(4); // two routes with an LCP band, one with a transfer band and one with a requests band
      for (const c of cells) {
        expect(c.fill).toBe(STRIP);
        expect(c.mark).toBe(MARKER);
        expect(Math.abs(c.fillMid)).toBeLessThanOrEqual(1);
        expect(Math.abs(c.markMid)).toBeLessThanOrEqual(1);
        expect(c.track).toBe(`${STRIP}px`);
        expect(c.trackFill).toBe(TRACK);
      }
      // control: the rows differ in height, so the strip is not just the height of one row
      expect(new Set(cells.map((c) => Math.round(c.cell))).size).toBeGreaterThanOrEqual(2);
    } finally {
      await close();
    }
  });

  it('a cell with no range has no track', async () => {
    const { page, close } = await open(WIDE);
    try {
      const style = (selector: string) =>
        page.locator(selector).first().evaluate((td) => ({ background: getComputedStyle(td).backgroundColor, before: getComputedStyle(td, '::before').content }));
      // the Requests of /r4 has a value (12) and no range: no spec budget and no limit, so its cell draws nothing
      const empty = await style('#overview .m tr:has(a[data-route="/r4"]) td.b:empty');
      expect(await page.locator('#overview .m tr:has(a[data-route="/r4"]) td.b:empty').first().evaluate((td) => td.nextElementSibling?.textContent)).toBe('12');
      expect(empty.background).toBe('rgba(0, 0, 0, 0)');
      expect(empty.before).not.toBe('""');
      // control: a cell that has a range draws its track
      const drawn = await style('#overview .m td.b:not(:empty)');
      expect(drawn.before).toBe('""');
    } finally {
      await close();
    }
  });

  it('a row with no note of its own is one line high', async () => {
    const { page, close } = await open(WIDE);
    try {
      const heights = async (route: string): Promise<number> => (await box(page, `#overview .m tbody tr:has(a[data-route="${route}"])`)).height;
      // a short route name keeps the first cell on one line, so the height is the cells' own
      expect(await heights('/r4')).toBeLessThan(ONE_LINE_ROW);
      // control: the row whose LCP budget differs from the heading's carries its own range and is taller
      expect(await heights('/shop/route-1')).toBeGreaterThanOrEqual(ONE_LINE_ROW);
    } finally {
      await close();
    }
  });

  async function box(page: Page, selector: string): Promise<{ x: number; y: number; width: number; height: number }> {
    const found = await page.locator(selector).first().boundingBox();
    if (found === null) throw new Error(`${selector} has no box`);
    return found;
  }

  it('at 390 the metrics table fits its box', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      const sizes = await page.getByRole('region', { name: 'Page metrics table' }).evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
      // control: the table still names every route and every column
      const text = await page.locator('#overview .m').innerText();
      expect(text).toContain('/r4');
      // the headings are drawn in capitals, which is what innerText gives back
      for (const column of ['LCP', 'TRANSFER', 'REQUESTS']) expect(text).toContain(column);
    } finally {
      await close();
    }
  });

  /** The three headings of the metrics table and, for each body row, the value cells (`td.n`) in column order. */
  const metricsGrid = (page: Page) =>
    page.locator('#overview .m').evaluate((table) => {
      const heads = [...table.querySelectorAll('thead th[colspan]')].map((th) => ({ text: th.textContent ?? '', ...th.getBoundingClientRect().toJSON() }));
      const rows = [...table.querySelectorAll('tbody tr')].map((tr) => ({
        route: tr.querySelector('th')?.textContent ?? '',
        routeBox: tr.querySelector('th')!.getBoundingClientRect().toJSON(),
        values: [...tr.querySelectorAll('td.n')].map((td) => {
          const text = td.firstChild;
          const range = document.createRange();
          if (text) range.selectNodeContents(text);
          return { text: td.firstChild?.textContent ?? '', box: td.getBoundingClientRect().toJSON(), lines: text ? new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size : 0 };
        }),
      }));
      return { heads, rows, table: table.getBoundingClientRect().toJSON() };
    });

  it.each([
    ['at 390', PHONE, 844],
    ['at 1440', WIDE, HEIGHT],
  ])('%s every heading of the metrics table lies over its own values', async (_label, width, height) => {
    const { page, close } = await open(width, height);
    try {
      const grid = await metricsGrid(page);
      expect(grid.heads).toHaveLength(3);
      expect(grid.rows.length).toBeGreaterThanOrEqual(5);
      for (const row of grid.rows) {
        expect(row.values, row.route).toHaveLength(3);
        row.values.forEach((value, i) => {
          const head = grid.heads[i]!;
          const centre = value.box.x + value.box.width / 2;
          expect(centre, `${row.route}: ${head.text}`).toBeGreaterThan(head.x);
          expect(centre, `${row.route}: ${head.text}`).toBeLessThan(head.x + head.width);
        });
      }
    } finally {
      await close();
    }
  });

  it('at 390 no number wraps and the long route does not crush the value columns', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      const grid = await metricsGrid(page);
      const long = grid.rows.find((r) => r.route.includes('/checkout/confirmation'));
      expect(long?.values.map((v) => v.text)).toEqual(['24 ms', '173 KB', '37']);
      for (const row of grid.rows) {
        for (const value of row.values) if (/^\d/.test(value.text)) expect(value.lines, `${row.route}: ${value.text}`).toBe(1);
      }
      // the route takes what is left: it wraps in a few lines (not a few letters a line), and leaves the table most of its width to the values
      expect(long!.routeBox.width).toBeGreaterThanOrEqual(PHONE_ROUTE_MIN);
      expect(long!.routeBox.width).toBeLessThan(grid.table.width * 0.6);
    } finally {
      await close();
    }
  });

  it('under print the phone rules do not apply: the bands stay and there is no arrow', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      await page.emulateMedia({ media: 'print' });
      const seen = await page.evaluate(() => {
        const fill = document.querySelector('#overview .m td.b i')!.getBoundingClientRect();
        return { fill: { width: fill.width, height: fill.height }, arrow: getComputedStyle(document.querySelector('nav.tabs ul')!, '::after').content };
      });
      // the band is drawn (a 12 px strip with a width), where the phone rule would give it no box at all
      expect(seen.fill.height).toBe(STRIP);
      expect(seen.fill.width).toBeGreaterThan(0);
      expect(seen.arrow).toBe('none');
    } finally {
      await close();
    }
  });

  /**
   * The strip of tabs: whether the last tab is beyond the nav's right edge (as scrolled now), and whether the arrow is drawn:
   * its box (content `›`) exists at every width under 900 px and takes no room in the strip, and its glyph, rule and
   * background are transparent unless more tabs lie beyond the edge (`.more`).
   */
  const stripState = (page: Page) =>
    page.locator('nav.tabs').evaluate((nav) => {
      const list = nav.querySelector('ul')!;
      const last = nav.querySelector('li:last-child a')!.getBoundingClientRect();
      const after = getComputedStyle(list, '::after');
      return {
        lastTabBeyondEdge: last.right > nav.getBoundingClientRect().right + 0.5,
        arrowContent: after.content,
        arrowDrawn: after.content !== 'none' && after.color !== 'rgba(0, 0, 0, 0)',
        scrollWidth: nav.scrollWidth,
        clientWidth: nav.clientWidth,
      };
    });

  it('when the tabs fit, the strip does not scroll and has no arrow, even where the arrow box alone would not fit (D271 part 17)', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      // the width of the seven tabs, from the left edge of the strip to the right edge of the last tab; it does not depend on the viewport
      const tabsWidth = await page.locator('nav.tabs').evaluate((nav) => {
        const last = nav.querySelector('li:last-child') as HTMLElement;
        return last.offsetLeft + last.offsetWidth;
      });
      const BODY_PADDING = 32; // 16 px each side under 900 px
      // 5 px more than the tabs need: they fit, but the arrow box (padding, glyph and rule) would not
      await page.setViewportSize({ width: tabsWidth + BODY_PADDING + 5, height: 844 });
      await page.waitForFunction((want) => document.querySelector('nav.tabs')!.clientWidth === want && !document.querySelector('nav.tabs')!.classList.contains('more'), tabsWidth + 5);
      const seen = await stripState(page);
      expect(seen.lastTabBeyondEdge).toBe(false);
      expect(seen.scrollWidth).toBeLessThanOrEqual(seen.clientWidth);
      expect(seen.arrowDrawn).toBe(false);
      // control: 5 px less than the tabs need, and the same page scrolls and draws the arrow
      await page.setViewportSize({ width: tabsWidth + BODY_PADDING - 5, height: 844 });
      await page.waitForFunction((want) => document.querySelector('nav.tabs')!.clientWidth === want && document.querySelector('nav.tabs')!.classList.contains('more'), tabsWidth - 5);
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
    ['600', 600, null], // the seven tabs are about this wide: the arrow must agree with the strip, whichever way it falls
    ['899', 899, false],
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

  it('at 1440 the strip has no arrow', async () => {
    const { page, close } = await open(WIDE);
    try {
      expect((await stripState(page)).arrowContent).toBe('none');
    } finally {
      await close();
    }
  });

  it('the arrow goes at the end of the scroll without moving the tabs, and returns at the start', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      const start = await stripState(page);
      expect(start.arrowDrawn).toBe(true);
      await page.locator('nav.tabs').evaluate((nav) => { nav.scrollLeft = nav.scrollWidth; });
      // the script answers the scroll event; poll the style, no timer
      await page.waitForFunction(() => getComputedStyle(document.querySelector('nav.tabs ul')!, '::after').color === 'rgba(0, 0, 0, 0)');
      const end = await page.locator('nav.tabs').evaluate((nav) => ({ atEnd: nav.scrollLeft + nav.clientWidth >= nav.scrollWidth - 1, scrollWidth: nav.scrollWidth }));
      expect(end.atEnd).toBe(true);
      // the arrow's box stays, so the strip is as wide as it was and the tabs do not jump
      expect(end.scrollWidth).toBe(start.scrollWidth);
      // control: back at the start the arrow returns
      await page.locator('nav.tabs').evaluate((nav) => { nav.scrollLeft = 0; });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('nav.tabs ul')!, '::after').color !== 'rgba(0, 0, 0, 0)');
    } finally {
      await close();
    }
  });

  it('a click on the last tab leaves the strip at its end, with no arrow', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      await page.getByRole('tab', { name: /^Review/ }).click();
      await page.waitForFunction(() => getComputedStyle(document.querySelector('nav.tabs ul')!, '::after').color === 'rgba(0, 0, 0, 0)');
      expect((await stripState(page)).lastTabBeyondEdge).toBe(false);
    } finally {
      await close();
    }
  });

  it('a tap on the right edge of the last tab reaches the tab: the arrow box takes no pointer events (D271 part 17)', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      await page.locator('nav.tabs').evaluate((nav) => { nav.scrollLeft = nav.scrollWidth; });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('nav.tabs ul')!, '::after').color === 'rgba(0, 0, 0, 0)');
      // a point 5 px inside the right edge of the last tab: under the arrow box, whose width is 28 px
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
  ])('at %s the Findings table breaks no word in its route, width, check and evidence cells or its headings', async (_label, width, height) => {
    const { page, close } = await open(width, height, '#findings');
    try {
      const cells = '#findings tbody td:nth-child(2), #findings tbody td:nth-child(3), #findings tbody td:nth-child(4), #findings tbody td:nth-child(6), #findings thead th';
      // a positive control: the table has the long route of the fixture, and the check ids that split in the capture
      const text = await page.locator('#findings tbody').innerText();
      for (const word of ['/perf/heavy-page', 'duplicate-requests']) expect(text).toContain(word);
      expect(await brokenWords(page, cells)).toEqual([]);
      if (width === PHONE) {
        // the table scrolls inside its box instead of crushing its columns
        const box = await page.locator('#findings .scroll').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
        expect(box.scroll).toBeGreaterThan(box.client);
        const route = await page.locator('#findings tbody tr', { hasText: '/perf/heavy-page' }).first().locator('td:nth-child(2)').evaluate((td) => ({ cell: td.getBoundingClientRect().width, text: td.querySelector('code')!.getBoundingClientRect().width }));
        expect(route.cell).toBeGreaterThanOrEqual(route.text);
      }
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
        // a positive control: the long route is in the tab's rows, so the check below has something to see
        expect(await page.locator(`#${tab} tbody th`).allInnerTexts()).toContain('/perf/heavy-page');
        expect(await brokenWords(page, `#${tab} tbody th`), tab).toEqual([]);
      } finally {
        await close();
      }
    }
  });

  it.each([
    ['1440', WIDE, HEIGHT],
    ['390', PHONE, 844],
  ])('at %s the route cell of the Lighthouse, Flows and Judgments tables is not broken inside a word (D271 part 17)', async (_label, width, height) => {
    for (const [tab, table] of [['performance', 'Lighthouse table'], ['routes', 'Flows table'], ['review', 'Judgments table']] as const) {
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

  it('at 1440 a page pass of the Routes tab is on one line', async () => {
    const { page, close } = await open(WIDE, HEIGHT, '#routes');
    try {
      const passes = await page.locator('#routes .pass').evaluateAll((els) => els.map((el) => ({ text: el.textContent, height: el.getBoundingClientRect().height })));
      expect(passes.length).toBeGreaterThanOrEqual(3);
      // a line is 14 px of text at 1.4 and a 22 px flag; a wrapped pass is twice that
      for (const p of passes) expect(p.height, p.text ?? '').toBeLessThan(PASS_LINE_MAX);
    } finally {
      await close();
    }
  });

  it('the spec path of a gating result is small and muted, below the result text', async () => {
    const { page, close } = await open(WIDE);
    try {
      const spec = await page.locator('#overview .g tbody small code').first().evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), colour: getComputedStyle(el).color, text: el.textContent }));
      expect(spec.text).toContain('smokejumper/specs/');
      expect(spec.size).toBeGreaterThanOrEqual(12);
      expect(spec.size).toBeLessThanOrEqual(13);
      expect(spec.colour).toBe(MUTED);
      // control: the route of a result stays at 15 px and ink
      const route = await page.locator('#overview .g tbody th code').first().evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), colour: getComputedStyle(el).color }));
      expect(route).toEqual({ size: 15, colour: INK });
    } finally {
      await close();
    }
  });

  it('at 390 no legend entry breaks across lines', async () => {
    const { page, close } = await open(PHONE, 844);
    try {
      const legend = await page.locator('#overview .legend').evaluate((p) => ({
        entries: [...p.querySelectorAll(':scope > span')].map((s) => ({ text: s.textContent, lines: new Set([...s.getClientRects()].map((r) => Math.round(r.top))).size })),
        height: p.getBoundingClientRect().height,
        line: parseFloat(getComputedStyle(p).lineHeight),
      }));
      expect(legend.entries.map((x) => x.text)).toEqual([' reference range', ' value', 'H above range', 'C gating', 'B advisory']);
      for (const entry of legend.entries) expect(entry.lines, entry.text ?? '').toBe(1);
      // control: the legend itself wraps at this width, so a split would have been possible
      expect(legend.height).toBeGreaterThan(legend.line * 1.5);
    } finally {
      await close();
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
      // the Overview metrics panel shows a size for each route, not the "not recorded" of a page written without the logs
      const metrics = page.locator('section[aria-labelledby="h-page-metrics"] tbody tr');
      expect(await metrics.count()).toBe(2);
      for (const text of await metrics.allTextContents()) {
        expect(text).toMatch(/\d+(\.\d)? (KB|MB)/);
        expect(text).not.toContain('not recorded');
      }
      await page.getByRole('tab', { name: /^Network/ }).click();
      expect(await page.evaluate(() => [...document.querySelectorAll('section.tab')].filter((s) => !(s as HTMLElement).hidden).map((s) => s.id))).toEqual(['network']);
      const rows = page.locator('#network tbody tr');
      expect(await rows.count()).toBe(2);
      for (const row of await rows.all()) {
        const requests = await row.locator('td.n').nth(0).innerText();
        const transfer = await row.locator('td.n').nth(1).innerText();
        expect(Number(requests)).toBeGreaterThanOrEqual(1);
        expect(transfer).not.toBe('not recorded');
        expect(transfer).toMatch(/^\d+(\.\d)? (KB|MB)$/);
      }
    } finally {
      await context.close();
    }
  });
});
