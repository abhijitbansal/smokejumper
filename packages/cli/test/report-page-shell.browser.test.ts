import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Finding, Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { COPY, FAVICON_HREF, THEME, type ReportExtras } from '@smokejumper/report';
import { passReport, sheetExtras, sheetReport, writeReportFixture } from './report-fixture';
import { rgbOf, CRITICAL_RED, WIDE, HEIGHT, PHONE_HEIGHT, TABS, useWideFace, catchAll, sortReport } from './report-page-shared';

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
      expect(await sections.count()).toBe(8);
      for (let i = 0; i < 8; i++) {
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
      expect(await page.getByRole('tab').count()).toBe(8);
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
      expect(await page.evaluate(() => [...document.querySelectorAll('[role="tab"]')].map((t) => (t as HTMLElement).tabIndex))).toEqual([0, -1, -1, -1, -1, -1, -1, -1]);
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
      const target = await page.evaluate(() => document.querySelector('#findings [data-finding]')?.id ?? '');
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
    // the per-size lines of the measures table carry a data-w: the first elements of the Performance tab that the width select acts on
    const { page, close } = await open(failServer, WIDE, { hash: '#performance' });
    try {
      const row = (width: string) => page.locator(`#performance [data-vital="lcp"] .pw[data-w="${width}"]`);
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

  it('the width select filters the values of the measures', async () => {
    const { page, close } = await open(failServer, WIDE, { hash: '#performance' });
    try {
      const shownWidths = (): Promise<string[]> =>
        page.evaluate(() => [...new Set([...document.querySelectorAll('#performance .pw[data-w]')].filter((r) => !(r as HTMLElement).hidden).map((r) => r.getAttribute('data-w') ?? ''))]);
      expect(await shownWidths()).toEqual(['375', '1440']); // control: a pass at each width has its value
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
      expect(heights).toHaveLength(8);
      for (const [i, height] of heights.entries()) expect(height, `section ${i}`).toBeGreaterThan(0);
      // each stacked section keeps its title, which tells them apart on paper (the screen hides it: the tab bar names it)
      const titles = await page.evaluate(() => [...document.querySelectorAll('.tab-title')].map((t) => t.getBoundingClientRect().height));
      expect(titles).toHaveLength(8);
      for (const height of titles) expect(height).toBeGreaterThan(0);
    } finally {
      await close();
    }
  });

  it('the glossary of the Performance tab is on screen and is not printed', async () => {
    const { page, close } = await open(failServer, WIDE, { hash: '#performance' });
    try {
      const glossary = page.locator('#performance [data-part="glossary"]');
      expect(await glossary.isVisible()).toBe(true); // control: on screen the fold is there
      await page.emulateMedia({ media: 'print' });
      expect(await glossary.isVisible()).toBe(false);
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

  it('the first screen answers: did it pass, what to fix first, is it slow, did an AI look', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      for (const selector of ['#overview [data-part="verdict"]', '#overview [data-fix]', '#overview [data-part="speed"]', '#overview [data-part="ai-line"]']) {
        const found = await box(page, selector);
        expect(found.y, selector).toBeGreaterThanOrEqual(0);
        expect(found.y + found.height, selector).toBeLessThanOrEqual(HEIGHT);
      }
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

  // D336: a stale spec is advice, never a warning. The colour is read from the page, so a rule that paints it in a warning colour fails here.
  it.each([['light', THEME.light], ['dark', THEME.dark]] as const)('the stale spec-refresh row is in the muted ink and no warning colour (%s)', async (scheme, tokens) => {
    const { page, close } = await open(staleSpecServer, WIDE, { mode: scheme === 'dark' ? 'night' : 'day' });
    try {
      const stale = '#overview [data-part="spec-refresh"][data-reviewed="stale"]';
      expect(await page.locator(stale).count()).toBe(1); // control: the page has the stale row this test reads
      const colour = await colourOf(page, stale);
      expect(colour).toBe(rgbOf(tokens.muted));
      for (const warning of [tokens.fail, tokens.must, tokens.should]) expect(colour).not.toBe(rgbOf(warning));
      // control: the fail verdict of the same page takes the fail colour, so the three colours above are told apart on this page
      expect(await colourOf(page, '[data-part="verdict"][data-verdict="fail"]')).toBe(rgbOf(tokens.fail));
    } finally {
      await close();
    }
  });

  it('at 390 the first fix is on the first screen', async () => {
    const { page, close } = await open(failServer, 390, { height: 844 });
    try {
      const fix = await box(page, '#overview [data-fix]');
      expect(fix.y).toBeGreaterThanOrEqual(0);
      expect(fix.y + fix.height).toBeLessThanOrEqual(844);
    } finally {
      await close();
    }
  });

  // The header, the tabs and the legend of the shell take about 430 px of a 667 px phone screen, so the first fix starts below it; the
  // verdict and the two lines that say whether it is slow and whether an AI looked are what the first screen holds.
  it('at 375 the verdict, the speed line and the AI line are on the first screen, and the first fix follows them', async () => {
    const { page, close } = await open(failServer, 375, { height: PHONE_HEIGHT });
    try {
      const verdict = await box(page, '#overview [data-part="verdict"]');
      const speed = await box(page, '#overview [data-part="speed"]');
      const ai = await box(page, '#overview [data-part="ai-line"]');
      expect(ai.y + ai.height).toBeLessThanOrEqual(PHONE_HEIGHT);
      expect(verdict.y).toBeLessThan(speed.y);
      expect(speed.y).toBeLessThan(ai.y);
      // control: the fix list is the next thing under them
      const fix = await box(page, '#overview [data-fix]');
      expect(fix.y).toBeGreaterThanOrEqual(ai.y + ai.height);
    } finally {
      await close();
    }
  });

  // A Linux runner has none of the faces the page names and draws a wider fallback: the search box, the heading and the
  // sentences then wrap onto more lines. Verdana is about that wide on a computer that has it; where it is missing too,
  // the fallback itself is the wide face.
  it('at 375 the verdict stays on the first screen in a wide fallback face', async () => {
    const { page, close } = await open(failServer, 375, { height: PHONE_HEIGHT, bypassCSP: true });
    try {
      await useWideFace(page);
      const verdict = await box(page, '#overview [data-part="verdict"]');
      expect(verdict.y + verdict.height).toBeLessThanOrEqual(PHONE_HEIGHT);
      // the search and the width share one line under the tabs, whatever the face
      const search = await box(page, '#q');
      const width = await box(page, '#w');
      expect(width.y).toBeLessThan(search.y + search.height);
      expect(width.x).toBeGreaterThanOrEqual(search.x + search.width);
    } finally {
      await close();
    }
  });

  // The face is made small, so that the tabs and the controls fit side by side whatever face the computer has.
  it.each([900, 1440])('at %i px the search and the width stand on the row of the tabs when they fit', async (width) => {
    const { page, close } = await open(failServer, width, { bypassCSP: true });
    try {
      await page.addStyleTag({ content: '.tabs a,.tabs a *{font-size:6px!important}.tabs a{padding:4px!important}.tools,.tools *{font-size:6px!important}.tools input{width:4rem!important}' });
      const strip = await box(page, '.tabs ul');
      const last = await box(page, '.tabs li:last-of-type');
      const search = await box(page, '#q');
      expect(search.y).toBeLessThan(strip.y + strip.height);
      expect(search.x).toBeGreaterThanOrEqual(last.x + last.width);
    } finally {
      await close();
    }
  });

  it('an address that opens the last tab scrolls the strip to it, clear of the arrow, and the search stays in view', async () => {
    const { page, close } = await open(failServer, 900, { bypassCSP: true });
    try {
      await page.addStyleTag({ content: '.tabs a{padding:12px 60px!important}' }); // the tabs never fit
      const id = (await page.locator('.tabs a').last().getAttribute('href')) as string;
      const right = async (): Promise<number> => { const b = await box(page, '.tabs li:last-of-type'); return b.x + b.width; };
      const nav = await box(page, '.tabs');
      expect(await right()).toBeGreaterThan(nav.x + nav.width); // control: it starts out of view
      await page.evaluate((hash) => { location.hash = hash; }, id);
      await expect.poll(right).toBeLessThanOrEqual(nav.x + nav.width + 1);
      const search = await box(page, '#q');
      expect(search.x).toBeGreaterThanOrEqual(nav.x - 1);
      expect(search.x + search.width).toBeLessThanOrEqual(nav.x + nav.width + 1);
    } finally {
      await close();
    }
  });

  it('an address that opens a tab in the middle scrolls it clear of the arrow', async () => {
    const { page, close } = await open(failServer, 900, { bypassCSP: true });
    try {
      await page.addStyleTag({ content: '.tabs a{padding:12px 60px!important}' });
      const nav = await box(page, '.tabs');
      const right = (): Promise<number> => page.locator('.tabs a').nth(4).evaluate((a) => a.getBoundingClientRect().right);
      expect(await right()).toBeGreaterThan(nav.x + nav.width); // control: it starts out of view
      const id = (await page.locator('.tabs a').nth(4).getAttribute('href')) as string;
      await page.evaluate((hash) => { location.hash = hash; }, id);
      await expect.poll(right).toBeLessThanOrEqual(nav.x + nav.width - 28); // the arrow is 28 px wide
    } finally {
      await close();
    }
  });

  it('a printed page keeps every tab label whole and all tabs on the sheet', async () => {
    const { page, close } = await open(failServer, 400, { bypassCSP: true });
    try {
      await useWideFace(page);
      await page.emulateMedia({ media: 'print' });
      const nav = await box(page, '.tabs');
      const tabs = await page.locator('.tabs a').evaluateAll((links) => links.map((a) => ({ space: getComputedStyle(a).whiteSpace, right: a.getBoundingClientRect().right })));
      expect(tabs.length).toBeGreaterThan(3);
      for (const tab of tabs) {
        expect(tab.space).toBe('nowrap');
        expect(tab.right).toBeLessThanOrEqual(nav.x + nav.width + 1);
      }
    } finally {
      await close();
    }
  });

  it('the secret callout counts the secrets in its heading, lists every one on a wide screen and one at 720 px and below', async () => {
    const base = passReport();
    const secret = (id: string, route: string, ruleId: string): Finding => ({
      ...sheetReport().findings[0]!, id, fingerprint: id.padEnd(64, 'a'), groupKey: id.padEnd(64, 'b'), source: 'security', gating: false, severity: 'critical', route, details: { ruleId },
    });
    const report: Report = { ...base, findings: [...base.findings, secret('sec000000001', '/a', 'secret-in-page'), secret('sec000000002', '/b', 'secret-in-url')] };
    const server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-secrets-'), report) });
    try {
      const entries = async (width: number): Promise<number> => {
        const { page, close } = await open(server, width);
        try {
          expect(await page.locator('#overview [data-part="secret-callout"] h2').innerText()).toBe(COPY.overview.secretTitleMany(2));
          return await page.locator('#overview [data-part="secret-callout"] li').evaluateAll((items) => items.filter((li) => getComputedStyle(li).display !== 'none').length);
        } finally {
          await close();
        }
      };
      expect(await entries(WIDE)).toBe(2);
      expect(await entries(720)).toBe(1);
      expect(await entries(721)).toBe(2); // control: the rule starts at 720
      const phone = await open(server, 375);
      try {
        const kinds = await phone.page.locator('#overview table.kinds').evaluate((t) => ({ display: getComputedStyle(t).display, overflowX: getComputedStyle(t).overflowX }));
        expect(kinds).toEqual({ display: 'block', overflowX: 'auto' });
      } finally {
        await phone.close();
      }
    } finally {
      await server.close();
    }
  });

  it('a fix on the Overview opens Findings at its finding', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      expect(await visibleTabs(page)).toEqual(['overview']);
      const id = await page.locator('#overview [data-fix]').first().getAttribute('data-fix');
      expect(id).not.toBeNull();
      await page.locator('#overview [data-fix]').first().locator('a').click();
      // the script reads the address on hashchange, after the click returns
      await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
      expect(await visibleTabs(page)).toEqual(['findings']);
      expect(await page.evaluate(() => location.hash)).toBe(`#finding-${id}`);
      expect(await page.locator(`#finding-${id}`).isVisible()).toBe(true);
    } finally {
      await close();
    }
  });

  it('the rest of the fixes link to the Must fix rows of Findings', async () => {
    const { page, close } = await open(failServer, WIDE);
    try {
      await page.locator('#overview [data-part="fix-list"] a[href="#findings?level=must"]').click();
      await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
      expect(await visibleTabs(page)).toEqual(['findings']);
      expect(await page.evaluate(() => location.hash)).toBe('#findings?level=must');
    } finally {
      await close();
    }
  });
});
