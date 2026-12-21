/**
 * A card of one problem on several pages (D414), in a browser. The oracle is what a reader can
 * see: the visible text of a card and the pictures and links that are drawn, never the markup or the script's data.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright';
import type { Finding, Report } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { finding, report } from '../../report/test/helpers';
import { manyMembers } from '../../report/test/members-shared';
import { tinyPng, writeReportFixture } from './report-fixture';

const A = 'aaaaaaaaaaa1';
const B = 'bbbbbbbbbbb2';
const SINGLE = 'ccccccccccc3';
const SECRET = 'ddddddddddd4';
const DOWN = 'eeeeeeeeeee5';

/** The member of the group on /a (1440 px) or /b (375 px): every word of it names its page. */
function member(page: 'a' | 'b', id: string, width: number): Finding {
  return finding({
    id, fingerprint: id.padEnd(64, '0'), groupKey: 'f'.repeat(64), route: `/${page}`, url: `http://localhost:3100/${page}`, viewports: [width],
    message: `Clipped on page ${page.toUpperCase()}`, selector: `.card-${page}`,
    evidence: { trace: `traces/${page}.zip`, requestLog: `requests/${page}.json`, pictures: [{ path: `screenshots/own-${page}@${width}.png`, viewport: width, box: true }] },
  });
}

const ignoredOn = (route: string, id: string): Finding =>
  finding({ id, fingerprint: id.padEnd(64, '0'), groupKey: '9'.repeat(64), source: 'console', route, status: 'suppressed', gating: false, severity: 'low', message: `Known noise on ${route}`, viewports: [375], suppression: { pattern: 'noise', reason: 'known' }, evidence: {} });

const own = (id: string, over: Partial<Finding>): Finding => finding({ id, fingerprint: id.padEnd(64, '0'), groupKey: id.padEnd(64, 'b'), evidence: {}, ...over });

/** In report order: the group of /a and /b, one finding on /aa, 25 pages of one console error, a secret, a page that did not load, two ignored. */
function membersFixture(): Report {
  const findings = [
    member('a', A, 1440),
    member('b', B, 375),
    own(SINGLE, { route: '/aa', url: 'http://localhost:3100/aa', viewports: [768], message: 'Clipped on page B too' }),
    ...manyMembers(25, () => ({ source: 'console', gating: false, severity: 'medium' }), '8'.repeat(64)),
    own(SECRET, { source: 'security', gating: false, severity: 'high', route: '/s', selector: undefined, message: 'secret-in-page: the page holds a key', details: { ruleId: 'secret-in-page' } }),
    own(DOWN, { source: 'page', route: '/down', selector: undefined, message: 'Page did not load', details: { kind: 'unreachable' } }),
    ignoredOn('/i1', '111111111111'),
    ignoredOn('/i2', '222222222222'),
  ];
  const pages = findings.map((f) => ({
    route: f.route, url: f.url, viewport: f.viewports[0]!, kind: 'page' as const, status: 200, durationMs: 100, metrics: { lcpMs: 100, cls: 0, inpMs: null, ttfbMs: 5 },
  }));
  return report(findings, { pages });
}

const GROUPS = 6;

describe('a card of several pages in a browser', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    const dir = await writeReportFixture(await makeTempDir('sj-rep-members-'), membersFixture(), {});
    for (const path of ['screenshots/own-a@1440.png', 'screenshots/own-b@375.png']) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), tinyPng());
    }
    server = await startServer({ dir });
  });

  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  async function open(hash: string, options: BrowserContextOptions = {}): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light', ...options });
    await blockNonLoopback(context);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${server.url}/report.html${hash}`);
    return { page, errors, close: () => context.close() };
  }

  /** The card of the group on /a and /b, and of the 25 pages; their `data-finding` is the first member's id. */
  const group = (page: Page): Locator => page.locator(`#findings article[data-finding="${A}"]`);
  const big = (page: Page): Locator => page.locator('#findings article[data-finding="c00000000001"]');
  const cardOf = (page: Page, id: string): Locator => page.locator(`#findings article[data-finding="${id}"]`);
  const where = (card: Locator): Promise<string[]> => card.locator('[data-field="where"] code:visible').allInnerTexts();
  /** The files of the pictures a reader sees, without their folder. */
  const pictures = (card: Locator): Promise<string[]> => card.locator('img:visible').evaluateAll((images) => images.map((img) => (img.getAttribute('src') ?? '').split('/').pop()!));
  const links = (card: Locator): Promise<string[]> => card.locator('[data-field="evidence"] a:visible').evaluateAll((all) => all.map((a) => a.getAttribute('href') ?? ''));
  const status = (page: Page): Promise<string> => page.locator('#f-status').innerText();
  const shownWhere = (page: Page): Promise<string[]> => page.locator('#findings [data-category-group="layout"] [data-field="where"] code:visible').allInnerTexts();

  async function expectPage(card: Locator, name: 'a' | 'b', other: 'a' | 'b'): Promise<void> {
    expect(await where(card)).toEqual([`/${name}`]);
    const text = await card.innerText();
    expect(text).toContain(`Clipped on page ${name.toUpperCase()}`);
    expect(text).not.toContain(`Clipped on page ${other.toUpperCase()}`);
    expect(await pictures(card)).toEqual([name === 'a' ? 'own-a@1440.png' : 'own-b@375.png']);
    expect(await links(card)).toEqual(expect.arrayContaining([`traces/${name}.zip`, `requests/${name}.json`]));
    expect(await links(card)).not.toContain(`traces/${other}.zip`);
  }

  it('shows the first page with no filter, and the page a route filter names with its own picture and files', async () => {
    const { page, errors, close } = await open('#findings');
    try {
      await expectPage(group(page), 'a', 'b');
      await page.locator('#f-route').selectOption('/b');
      await expectPage(group(page), 'b', 'a');
      expect(await group(page).locator('details.also > summary').innerText()).toBe('Also on 1 other page');
      await group(page).locator('details.more > summary').click();
      expect(await group(page).locator('details.more code:visible').allInnerTexts()).toContain('.card-b');
      expect(await group(page).locator('details.more code:visible').allInnerTexts()).not.toContain('.card-a');
      await page.locator('#f-clear').click();
      await expectPage(group(page), 'a', 'b');
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('follows the address on load, on a change of it and on Back', async () => {
    const { page, close } = await open('#findings?route=%2Fb');
    try {
      await expectPage(group(page), 'b', 'a');
      await page.evaluate(() => { location.hash = '#findings?route=%2Fa'; });
      await page.waitForFunction(() => (document.getElementById('f-route') as HTMLSelectElement).value === '/a');
      await expectPage(group(page), 'a', 'b');
      await page.goBack();
      await page.waitForFunction(() => (document.getElementById('f-route') as HTMLSelectElement).value === '/b');
      await expectPage(group(page), 'b', 'a');
    } finally {
      await close();
    }
  });

  it.each([
    ['the Routes tab', '#routes', '#routes a[data-route="/b"]'],
    ['the Overview', '#overview', '#overview [data-part="by-route"] a[href="#findings?route=%2Fb"]'],
  ])('shows the page of a route link from %s', async (_from, hash, link) => {
    const { page, close } = await open(hash);
    try {
      await page.locator(link).click();
      await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
      await expectPage(group(page), 'b', 'a');
    } finally {
      await close();
    }
  });

  it('asks one page to have both the route and the width', async () => {
    const { page, close } = await open('#findings?route=%2Fa&w=375');
    try {
      expect(await group(page).isVisible()).toBe(false);
      expect(await status(page)).toBe(`Showing 0 of ${GROUPS} rows`);
      // control: the same route at the width it has
      await page.locator('#w').selectOption('1440');
      await expectPage(group(page), 'a', 'b');
    } finally {
      await close();
    }
  });

  it('orders by the route and the screen size of the page each card shows', async () => {
    const { page, close } = await open('#findings?sort=route');
    try {
      expect(await shownWhere(page)).toEqual(['/a', '/aa']);
      await page.locator('#q').fill('page b');
      expect(await shownWhere(page)).toEqual(['/aa', '/b']);
      await page.locator('#f-sort').selectOption('width');
      expect(await shownWhere(page)).toEqual(['/b', '/aa']);
      await page.locator('#q').fill('');
      expect(await shownWhere(page)).toEqual(['/aa', '/a']);
    } finally {
      await close();
    }
  });

  it('shows the member a finding address names, until a filter is changed', async () => {
    const { page, close } = await open(`#finding-${B}`);
    try {
      await expectPage(group(page), 'b', 'a');
      expect(await group(page).evaluate((card) => { const box = card.getBoundingClientRect(); return box.top < window.innerHeight && box.bottom > 0; })).toBe(true);
      await page.locator('#f-route').selectOption('/a');
      await expectPage(group(page), 'a', 'b');
      await page.locator('#f-clear').click();
      await expectPage(group(page), 'a', 'b');
    } finally {
      await close();
    }
  });

  it('opens the ignored findings for an address that names one of them', async () => {
    const { page, close } = await open('#finding-222222222222');
    try {
      expect(await where(cardOf(page, '111111111111'))).toEqual(['/i2']);
      expect(await page.locator('#f-sup').isChecked()).toBe(true);
    } finally {
      await close();
    }
  });

  it('goes to another page from the list, drops a width that page does not have, and keeps the focus on the card', async () => {
    const { page, close } = await open('#findings?w=1440');
    try {
      await group(page).locator('details.also > summary').click();
      const link = group(page).locator('details.also a:visible');
      expect(await link.allInnerTexts()).toEqual(['/b']);
      await link.focus();
      await page.keyboard.press('Enter');
      await expectPage(group(page), 'b', 'a');
      expect(await page.locator('#f-route').inputValue()).toBe('/b');
      expect(await page.locator('#w').inputValue()).toBe('');
      expect(await group(page).locator('details.also a:visible').allInnerTexts()).toEqual(['/a']);
      expect(await page.evaluate(() => document.activeElement?.closest('article')?.getAttribute('data-finding'))).toBe(A);
    } finally {
      await close();
    }
  });

  it('shows the route, address and words of a page past the rendered ones, and no file of another page', async () => {
    const { page, errors, close } = await open('#findings?route=%2Fp024');
    try {
      expect(await where(big(page))).toEqual(['/p024']);
      const text = await big(page).innerText();
      expect(text).toContain('Text is clipped on /p024');
      expect(text).toContain('http://localhost:3100/p024');
      expect(text).toContain('.row-24');
      expect(text).toContain('The pictures and files of this page are not on this report page.');
      expect(text).not.toContain('/p001');
      expect(await links(big(page))).toEqual([]);
      expect(await pictures(big(page))).toEqual([]);
      await page.locator('#f-clear').click();
      expect(await where(big(page))).toEqual(['/p001']);
      expect(await big(page).innerText()).not.toContain('not on this report page');
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('with no script shows the first page only, and the others in the list', async () => {
    const { page, close } = await open('#findings', { javaScriptEnabled: false });
    try {
      await expectPage(group(page), 'a', 'b');
      await group(page).locator('details.also > summary').click();
      expect(await group(page).locator('details.also li:visible code').allInnerTexts()).toEqual(['/b']);
    } finally {
      await close();
    }
  });

  it('prints one page of a card', async () => {
    const { page, close } = await open('#findings');
    try {
      await page.emulateMedia({ media: 'print' });
      await expectPage(group(page), 'a', 'b');
    } finally {
      await close();
    }
  });
});
