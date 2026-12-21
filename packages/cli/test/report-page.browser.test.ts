import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Finding, Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { latestRun, page as cleanPage, runCli, tempProject } from './helpers';
import { COPY, FAVICON_HREF, THEME, type ReportExtras } from '@smokejumper/report';
import { catchAllReport, passReport, sheetExtras, sheetReport, writeReportFixture } from './report-fixture';
import { referenceReport } from './reference-fixture';
import { EXAMPLE_LINE, exampleConfig, exampleReport, fullReport, gitOf, hostileReport, setupReport, v03Report } from '../../report/test/run-setup-fixture';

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
const RIGHT_MARGIN_MAX = 60;
const TABS = ['overview', 'findings', 'compare', 'routes', 'performance', 'network', 'anomalies', 'review'] as const;

/** Draws the page in a wide fallback face (the context must have been opened with `bypassCSP`, or the style tag is refused). */
const useWideFace = async (page: Page): Promise<void> => {
  await page.addStyleTag({ content: '*{font-family:Verdana,"DejaVu Sans",sans-serif!important}' });
};

/** A pattern route crawled at three URLs, with one finding at the first: its card lists that one URL, which the route does not say. */
const catchAll = catchAllReport({ urls: 3, findingAt: 1 });

/**
 * Three Must fix overflow findings on three routes, in the order /c, /a, /b: by route that is a, b, c; by screen size (c at 375, b at
 * 768, a at 1440) it is c, b, a. They share a level and a category, so they sit in one list and the sort moves them inside it.
 */
function sortReport(): Report {
  const base = sheetReport();
  const overflow = (id: string, route: string, viewports: number[]): Finding => ({
    id, fingerprint: id.padEnd(64, 'a'), groupKey: id.padEnd(64, 'b'), source: 'overflow', severity: 'high', status: 'new', gating: true,
    route, url: `http://localhost:3100${route}`, viewports, message: `Text is clipped on ${route}`, selector: '.card', evidence: { screenshot: `screenshots/${id}.png` },
  });
  const findings = [overflow('sortc0000001', '/c', [375]), overflow('sorta0000002', '/a', [1440]), overflow('sortb0000003', '/b', [768])];
  return { ...base, findings, summary: { ...base.summary, findings: 3, gating: 3, new: 3, baseline: 0, suppressed: 0 } };
}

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
      await scrollStrip(page, 'end');
      expect((await stripState(page)).lastTabBeyondEdge).toBe(false);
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
