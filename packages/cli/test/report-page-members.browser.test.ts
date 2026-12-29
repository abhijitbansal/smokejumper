/**
 * A card of one problem on several pages (D414), and the Ignore button (D413), in a browser. The oracle is what a reader can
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
const RUN = '20261203-120000-abcd';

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
      if (hash === '#overview') await page.locator('#overview [data-part="details"] > summary').click();
      await page.locator(link).click();
      await page.waitForFunction(() => !(document.getElementById('findings') as HTMLElement).hidden);
      await expectPage(group(page), 'b', 'a');
    } finally {
      await close();
    }
  });

  it('opens as many cards from each count of the Routes tab as the count says, also with cards of several pages and ignored findings', async () => {
    const { page, close } = await open('#routes');
    try {
      const links = await page.locator('#routes .items a').evaluateAll((all) => all.map((a) => ({ href: a.getAttribute('href') ?? '', n: Number.parseInt(a.textContent ?? '', 10) })));
      expect(links.length).toBeGreaterThan(5); // control: /a, /b, /aa and the pages of the shared error are all tried
      const opened: typeof links = [];
      for (const { href } of links) {
        await page.evaluate(() => { location.hash = '#routes'; });
        await page.locator(`#routes .items a[href="${href}"]`).evaluate((a) => (a as HTMLElement).click());
        const [route, level] = [decodeURIComponent(/route=([^&]*)/.exec(href)?.[1] ?? ''), /level=(\w+)/.exec(href)?.[1]];
        await page.waitForFunction(([r, l]) => (document.getElementById('f-route') as HTMLSelectElement).value === r && location.hash.includes(`level=${l}`), [route, level]);
        opened.push({ href, n: await page.locator('#findings [data-finding]').evaluateAll((cards) => cards.filter((card) => card.checkVisibility()).length) });
      }
      expect(opened).toEqual(links);
    } finally {
      await close();
    }
  });

  it('counts and opens a card on the routes where it is not ignored only', async () => {
    const openOn = (route: 'a' | 'b', id: string, width: number): Finding => member(route, id, width);
    const ignored: Finding = { ...openOn('a', A, 1440), status: 'suppressed', gating: false, suppression: { pattern: 'x', reason: 'known' } };
    const mixed = report([ignored, openOn('b', B, 375), own(SINGLE, { route: '/a', url: 'http://localhost:3100/a', viewports: [1440], message: 'Clipped' })]);
    const own2 = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-mixed-'), mixed, {}) });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      const shown = async (query: string): Promise<Array<string | null>> => {
        await page.goto('about:blank');
        await page.goto(`${own2.url}/report.html#findings?${query}`);
        return page.locator('#findings [data-finding]').evaluateAll((cards) => cards.filter((card) => card.checkVisibility()).map((card) => card.getAttribute('data-finding')));
      };
      expect(await shown('route=%2Fa')).toEqual([SINGLE]);
      expect(await shown('route=%2Fb')).toHaveLength(1);
      expect(await shown('route=%2Fa&sup=1')).toHaveLength(2); // control: the ignored one is there to be seen
    } finally {
      await context.close();
      await own2.close();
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

  it('shows the member an address names when the address changes in the open page', async () => {
    const { page, close } = await open('#findings?route=%2Fa');
    try {
      await expectPage(group(page), 'a', 'b');
      await page.evaluate((id) => { location.hash = `#finding-${id}`; }, B);
      await page.waitForFunction(() => (document.getElementById('f-route') as HTMLSelectElement).value === '');
      await expectPage(group(page), 'b', 'a');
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
      expect(await page.locator('[data-ignore]:visible, [data-ig-bar]:visible').count()).toBe(0);
    } finally {
      await close();
    }
  });

  it('prints one page of a card, and neither the buttons nor the bar', async () => {
    const { page, close } = await open('#findings');
    try {
      await group(page).locator('[data-ig="open"]').click();
      await group(page).locator('[data-ig="page"]').click();
      expect(await page.locator('[data-ig-bar]').isVisible()).toBe(true); // control: on screen it is there
      await page.emulateMedia({ media: 'print' });
      await expectPage(group(page), 'a', 'b');
      expect(await page.locator('[data-ignore]:visible, [data-ig-bar]:visible').count()).toBe(0);
    } finally {
      await close();
    }
  });

  describe('the Ignore button', () => {
    const command = (page: Page): Promise<string> => page.locator('[data-ig-cmd]').innerText();
    const choose = async (card: Locator, what: 'page' | 'all' | 'remove'): Promise<void> => {
      await card.locator('[data-ig="open"]').click();
      await card.locator(`[data-ig="${what}"]`).click();
    };

    it('collects the choices in one bar that builds the command from a cleaned reason', async () => {
      const { page, close } = await open('#findings', { permissions: ['clipboard-read', 'clipboard-write'] });
      try {
        const bar = page.locator('[data-ig-bar]');
        expect(await bar.isVisible()).toBe(false);
        await choose(group(page), 'page');
        expect(await bar.locator('[data-ig-count]').innerText()).toBe('1 finding chosen');
        expect(await bar.locator('[data-ig-need]').isVisible()).toBe(true);
        expect(await bar.locator('[data-copy]').isVisible()).toBe(false);
        await page.locator('#ig-reason').fill('"; rm -rf ~ # $(x) `id` %PATH% !! принято');
        const expected = `npx smokejumper ignore ${A} --run ${RUN} --reason "; rm -rf # (x) id PATH принято"`;
        expect(await command(page)).toBe(expected);
        expect(await bar.locator('[data-ig-dropped]').isVisible()).toBe(true);
        await bar.locator('[data-copy]').click();
        await page.waitForFunction(() => document.querySelector('[data-ig-bar] [data-copy]')?.textContent === 'Copied');
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
        await page.locator('#ig-reason').fill('known, fix in sprint 12');
        expect(await bar.locator('[data-ig-dropped]').isVisible()).toBe(false);
        await choose(cardOf(page, SINGLE), 'all');
        expect(await command(page)).toBe(`npx smokejumper ignore ${A} --everywhere ${SINGLE} --run ${RUN} --reason "known, fix in sprint 12"`);
        expect(await bar.locator('[data-ig-count]').innerText()).toBe('2 findings chosen');
      } finally {
        await close();
      }
    });

    it('names the page on screen, says when another page of the card is in the list, and removes', async () => {
      const { page, close } = await open('#findings?route=%2Fb');
      try {
        const open = group(page).locator('[data-ig="open"]');
        await page.locator('[data-ig-bar]').waitFor({ state: 'hidden' });
        await choose(group(page), 'page');
        await page.locator('#ig-reason').fill('known');
        expect(await command(page)).toBe(`npx smokejumper ignore ${B} --run ${RUN} --reason "known"`);
        expect(await open.innerText()).toBe('In the list: this page');
        await page.locator('#f-route').selectOption('/a');
        expect(await open.innerText()).toBe('In the list: another page');
        await choose(group(page), 'all');
        expect(await command(page)).toBe(`npx smokejumper ignore --everywhere ${A} --run ${RUN} --reason "known"`);
        expect(await open.innerText()).toBe('In the list: everywhere');
        await choose(group(page), 'remove');
        expect(await open.innerText()).toBe('Ignore');
        expect(await page.locator('[data-ig-bar]').isVisible()).toBe(false);
        expect(await page.evaluate(() => location.hash)).toBe('#findings?route=%2Fa');
      } finally {
        await close();
      }
    });

    it('works from the keyboard and gives the focus back to the button', async () => {
      const { page, close } = await open('#findings');
      try {
        const opener = group(page).locator('[data-ig="open"]');
        await opener.focus();
        await page.keyboard.press('Enter');
        expect(await opener.getAttribute('aria-expanded')).toBe('true');
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('On this page only');
        expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).not.toBe('none');
        await page.keyboard.press('Enter');
        expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('In the list: this page');
      } finally {
        await close();
      }
    });

    it('offers no Everywhere for a secret, and no button for a page that did not load or a finding ignored already', async () => {
      const { page, close } = await open('#findings?sup=1');
      try {
        await cardOf(page, SECRET).locator('[data-ig="open"]').click();
        expect(await cardOf(page, SECRET).locator('button[data-ig]:visible').allInnerTexts()).toEqual(['Ignore', 'On this page only']);
        expect(await cardOf(page, DOWN).locator('[data-ig]').count()).toBe(0);
        expect(await cardOf(page, DOWN).innerText()).toContain('add it to exclude in the config');
        expect(await cardOf(page, '111111111111').locator('button[data-ig]:visible').count()).toBe(0);
      } finally {
        await close();
      }
    });

    it.each(['Day', 'Night'] as const)('fits a phone, in %s mode, with the bar and the list open', async (mode) => {
      const { page, close } = await open('#findings', { viewport: { width: 390, height: 844 } });
      try {
        const bar = page.locator('[data-ig-bar]');
        const ground = (): Promise<string> => bar.evaluate((el) => getComputedStyle(el).backgroundColor);
        await choose(group(page), 'page');
        await page.locator('#ig-reason').fill('known');
        await group(page).locator('details.also > summary').click();
        await big(page).locator('details.also > summary').click();
        const day = await ground();
        if (mode === 'Night') await page.locator('[data-part="mode-toggle"]').click();
        // control: Night is the page's own switch, and the bar takes its ground
        expect((await ground()) === day).toBe(mode === 'Day');
        expect(await bar.isVisible()).toBe(true); // control: the bar is what is measured
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      } finally {
        await close();
      }
    });
  });
});

/**
 * A card of more elements than it renders, of four `groupKey`s, the last three at the end of the report: it renders one of
 * each first, so the elements it leaves out are not the last ones. Every way into the card must show the element it names.
 */
describe('every way into a card of more elements than it renders (D414)', () => {
  const COUNT = 26;
  const ALL = Array.from({ length: COUNT }, (_, i) => i);
  const id = (i: number): string => `d000000000${String(i).padStart(2, '0')}`;
  const route = (i: number): string => (i === 22 ? '/b' : '/a');
  const width = (i: number): number => (i === 17 ? 768 : 375);
  const key = (i: number): string => (i < 23 ? 'a' : 'bcd'[i - 23]!).repeat(64);
  /** one of each `groupKey` is rendered before a second of the first: elements 17 to 22 are past the 20 */
  const past = (i: number): boolean => i >= 17 && i <= 22;
  const NOT_HERE = 'The pictures and files of this page are not on this report page.';
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    const findings = ALL.map((i) => finding({
      id: id(i), fingerprint: id(i).padEnd(64, '0'), groupKey: key(i), source: 'a11y', route: route(i), url: `http://localhost:3100${route(i)}`, viewports: [width(i)],
      selector: `#s${i}`, message: `No name on element number${i}.`, details: { ruleId: 'link-name', html: '<a class="icon" href="/x">' },
      evidence: { pictures: [{ path: `screenshots/own-${i}.png`, viewport: width(i), box: true }] },
    }));
    const pages = [['/a', 375], ['/a', 768], ['/b', 375]].map(([at, viewport]) => ({ route: String(at), url: `http://localhost:3100${at}`, viewport: Number(viewport), kind: 'page' as const, status: 200, durationMs: 100, metrics: { lcpMs: 100, cls: 0, inpMs: null, ttfbMs: 5 } }));
    const dir = await writeReportFixture(await makeTempDir('sj-rep-past-'), report(findings, { pages }), {});
    await mkdir(join(dir, 'screenshots'), { recursive: true });
    for (const i of ALL) await writeFile(join(dir, `screenshots/own-${i}.png`), tinyPng());
    server = await startServer({ dir });
  });

  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  async function open(hash: string): Promise<{ page: Page; card: Locator; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html${hash}`);
    return { page, card: page.locator(`#findings article[data-finding="${id(0)}"]`), close: () => context.close() };
  }

  /** What the card says of the element on screen: its place, the element, its pictures, and that it has none. */
  const shownOf = async (card: Locator): Promise<unknown> => {
    // the picture of an accessibility fault is one click away: open it as a reader does
    for (const summary of await card.locator('details.shot:not([open]) > summary:visible').all()) await summary.click();
    return {
      place: await card.locator('[data-field="where"] code:visible').allInnerTexts(),
      element: await card.locator('[data-field="element"] code:visible, [data-fill="selector"]:visible').allInnerTexts(),
      pictures: await card.locator('img:visible').evaluateAll((images) => images.map((img) => (img.getAttribute('src') ?? '').split('/').pop()!)),
      saysNone: (await card.innerText()).includes(NOT_HERE),
    };
  };
  const wanted = (i: number): unknown => ({ place: [route(i)], element: [`#s${i}`], pictures: past(i) ? [] : [`own-${i}.png`], saysNone: past(i) });
  const expectElement = (card: Locator, i: number): Promise<void> => expect.poll(() => shownOf(card), { message: `element ${i}` }).toEqual(wanted(i));

  it('a link to each finding', async () => {
    const { page, card, close } = await open('#findings');
    try {
      expect(await page.locator('#findings article[data-finding]').count()).toBe(1); // control: they are one card
      for (const i of ALL) {
        await page.evaluate((hash) => { location.hash = hash; }, `#finding-${id(i)}`);
        await expectElement(card, i);
      }
    } finally {
      await close();
    }
  });

  it('the list of the other elements of the page, and that of the other pages', async () => {
    const { card, close } = await open('#findings');
    try {
      await card.locator('[data-here="/a"] > summary').click();
      for (const i of [...ALL.slice(1).filter((n) => n !== 22), 0]) {
        await card.locator(`[data-here="/a"] a[data-also="${id(i)}"]`).click();
        await expectElement(card, i);
      }
      await card.locator('details.also:not([data-here]) > summary').click();
      await card.locator(`a[data-also="${id(22)}"]`).click();
      await expectElement(card, 22);
    } finally {
      await close();
    }
  });

  it('a route filter, a width filter and a search, whose first element is one past the rendered ones', async () => {
    const { page, card, close } = await open('#findings');
    try {
      await page.locator('#f-route').selectOption('/b');
      await expectElement(card, 22);
      await page.locator('#f-clear').click();
      await page.locator('#w').selectOption('768');
      await expectElement(card, 17);
      await page.locator('#f-clear').click();
      for (const i of [19, 21, 24]) {
        await page.locator('#q').fill(`number${i}.`);
        await expectElement(card, i);
      }
    } finally {
      await close();
    }
  });
});

/** A finding seen at two sizes with a picture of each: a size filter puts the picture of that size first (D414). */
describe('the pictures of a card under a size filter', () => {
  const BOTH = 'f00000000001';
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    const shot = (width: number) => ({ path: `screenshots/both@${width}.png`, viewport: width, box: true });
    const seen = finding({ id: BOTH, fingerprint: BOTH.padEnd(64, '0'), source: 'console', route: '/a', viewports: [375, 1728], evidence: { pictures: [shot(375), shot(1728)] } });
    const pages = [375, 1728].map((viewport) => ({ route: '/a', url: 'http://localhost:3100/a', viewport, kind: 'page' as const, status: 200, durationMs: 100, metrics: { lcpMs: 100, cls: 0, inpMs: null, ttfbMs: 5 } }));
    const dir = await writeReportFixture(await makeTempDir('sj-rep-sizes-'), report([seen], { pages }), {});
    for (const width of [375, 1728]) {
      await mkdir(join(dir, 'screenshots'), { recursive: true });
      await writeFile(join(dir, `screenshots/both@${width}.png`), tinyPng());
    }
    server = await startServer({ dir });
  });

  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  it('shows the picture of the chosen size first and open, and puts the order back without the filter', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      await blockNonLoopback(context);
      const page = await context.newPage();
      await page.goto(`${server.url}/report.html#findings`);
      const card = page.locator(`#findings article[data-finding="${BOTH}"]`);
      const pictures = card.locator('[data-field="evidence"] .shot');
      const order = () => pictures.evaluateAll((all) => all.map((el) => `${el.querySelector('img')?.getAttribute('src')?.split('@')[1]} ${el.hasAttribute('open') ? 'open' : 'closed'}`));
      expect(await order()).toEqual(['375.png closed', '1728.png closed']);
      await page.locator('#w').selectOption('1728');
      expect(await order()).toEqual(['1728.png open', '375.png closed']);
      expect(await card.locator('figcaption:visible').allInnerTexts()).toEqual([expect.stringContaining('1728')]);
      await page.locator('#w').selectOption('375');
      expect(await order()).toEqual(['375.png open', '1728.png closed']);
      await page.locator('#w').selectOption('');
      expect(await order()).toEqual(['375.png closed', '1728.png closed']);
    } finally {
      await context.close();
    }
  });
});
