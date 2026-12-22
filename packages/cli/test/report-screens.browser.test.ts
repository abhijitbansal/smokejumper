import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import type { Report, RunScreen } from '@smokejumper/core';
import type { ComparedRun, ReportExtras } from '@smokejumper/report';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { sheetExtras, sheetReport, writeReportFixture } from './report-fixture';
import { useWideFace } from './report-page-shared';

const PHONE = 390;
/** The longest names a config takes, with no place to break a line: the widest letters. */
const LONG = 'W'.repeat(32);
const LONG_TOO = 'M'.repeat(32);
const SCREENS: RunScreen[] = [
  { name: LONG, width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'windows-16', width: 1536, height: 960 },
  { name: LONG_TOO, width: 1728, height: 1117 },
];

/** The sheet report at four screen sizes: every route is loaded at each, and each problem is seen at one long name or at two sizes. */
function fourSizes(): { report: Report; extras: ReportExtras } {
  const base = sheetReport();
  const routes = [...new Map(base.pages.map((p) => [`${p.kind} ${p.route} ${p.url}`, p])).values()];
  const report: Report = {
    ...base,
    run: { ...base.run, screens: SCREENS },
    pages: routes.flatMap((p) => SCREENS.map((s) => ({ ...p, viewport: s.width }))),
    findings: [
      ...base.findings.map((f, i) => ({ ...f, viewports: i % 2 === 0 ? [375] : [1536, 1728] })),
      // a slow page load: the Performance tab says the screen of each of these rows
      { ...base.findings[0]!, id: 'slow00000001', fingerprint: 's'.repeat(64), groupKey: 't'.repeat(64), source: 'perf', gating: false, severity: 'low', viewports: [1728], message: 'The page took 7.0 s to load', details: { ruleId: 'slow-load', band: 'fail', actual: 7000, threshold: 5000, unit: 'ms' } },
    ],
  };
  const sheet = sheetExtras();
  const network = sheet.network!;
  const extras: ReportExtras = { ...sheet, network: { ...network, pages: SCREENS.map((s) => ({ ...network.pages[0]!, viewport: s.width })) }, compare: earlierRun() };
  return { report, extras };
}

/** A comparison with a run at other sizes: its note and one fixed problem name a screen with a long name. */
function earlierRun(): NonNullable<ReportExtras['compare']> {
  const none = { rows: [], total: 0 };
  const run: ComparedRun = {
    ref: '20261201-090000-aaaa', startedAt: '2026-12-01T09:00:00.000Z', command: 'run', baseURL: 'http://localhost:3100', toolVersion: '0.4.0', verdict: 'FAIL', how: 'group',
    fresh: none, fixed: { rows: [{ level: 'must', source: 'overflow', route: '/shop/route-1', routes: 1, viewports: [1728], message: 'Text is clipped', groupKey: 'g'.repeat(64) }], total: 1 }, nowGating: none,
    still: 0, nowIgnored: 0, unseen: 0, notCompared: 0, notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, rules: 0, cut: 0 },
    slower: none, faster: none, transferCompared: true, config: none, notes: ['viewports'],
    sizes: { added: [{ width: 1728, name: LONG_TOO }], removed: [{ width: 1440, name: LONG }], resized: [] },
  };
  return { runs: [run], selected: run.ref, history: [], historyCut: false, trends: [], trendsTotal: 0 };
}

describe('report.html at 390 px with four screen sizes and long names', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    const { report, extras } = fourSizes();
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-screens-'), report, extras) });
  });
  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  async function open(hash: string): Promise<{ page: Page; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: PHONE, height: 844 }, bypassCSP: true });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html${hash}`);
    await useWideFace(page);
    return { page, close: () => context.close() };
  }

  it.each(['overview', 'findings', 'compare', 'routes', 'performance', 'network'])('the tab %s shows the long names without scrolling sideways', async (id) => {
    const { page, close } = await open(`#${id}`);
    try {
      await page.locator(`#${id}`).waitFor({ state: 'visible' });
      await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
      const said = await page.locator(`#${id}`).evaluate((section) => section.textContent ?? '');
      expect(said).toMatch(/W{32}|M{32}/);
      const sizes = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
    } finally {
      await close();
    }
  });

  it('the width filter offers the long names and stays inside the screen', async () => {
    const { page, close } = await open('#findings');
    try {
      const select = page.locator('select#w');
      await select.waitFor({ state: 'visible' });
      expect(await select.locator('option').allTextContents()).toEqual(['All widths', `${LONG} (375 px)`, 'tablet (768 px)', '16-inch Windows laptop (1536 px)', `${LONG_TOO} (1728 px)`]);
      await select.selectOption('1728');
      const box = (await select.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE);
      const sizes = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
    } finally {
      await close();
    }
  });
});
