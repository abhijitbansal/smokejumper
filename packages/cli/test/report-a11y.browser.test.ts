import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { a11y } from '@smokejumper/checks';
import { createLinkStatusCache, runPagePass, type CheckPlugin, type CheckSession } from '@smokejumper/core';
import { renderHtml } from '@smokejumper/report';
import { request as pwRequest, type APIRequestContext, type Browser, type Page } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BUGGY_PAGE, latestRun, runCli, tempProject } from './helpers';
import { richReport } from './report-fixture';
import { makeTempDir } from '../../../test/helpers/tmp';

const PHONE_HEIGHT = 667;

describe('rendered HTML report', () => {
  let browser: Browser;
  let site: TestServer;
  let reportServer: TestServer;
  let fixtureServer: TestServer;
  let api: APIRequestContext;
  beforeAll(async () => {
    browser = await connectBrowser();
    api = await pwRequest.newContext();
    site = await startServer({ routes: { '/buggy': respond.html(BUGGY_PAGE) } });
    const dir = await makeTempDir('sj-rep-fixture-');
    await writeFile(join(dir, 'report.html'), renderHtml(richReport()));
    fixtureServer = await startServer({ dir });
  });
  afterAll(async () => {
    await api.dispose();
    await browser.close();
    await site.close();
    await reportServer?.close();
    await fixtureServer?.close();
  });

  async function openFixture(width: number, colorScheme: 'light' | 'dark' = 'light'): Promise<{ page: Page; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width, height: PHONE_HEIGHT }, colorScheme });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${fixtureServer.url}/report.html`);
    return { page, close: () => context.close() };
  }

  it('has no serious or critical accessibility violations at 375 and 1440', async () => {
    const cwd = await tempProject();
    const r = await runCli(['crawl', `${site.url}/buggy`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(1);
    const run = await latestRun(cwd);
    expect(run.report.findings.length).toBeGreaterThan(0);
    reportServer = await startServer({ dir: run.dir });
    for (const width of [375, 1440]) {
      const pass = await runPagePass({
        browser, route: '/report', url: `${reportServer.url}/report.html`, width, checks: [a11y], devServer: false,
        links: createLinkStatusCache(api), excludes: [], runDir: await makeTempDir('sj-rep-'), key: `report@${width}`,
        timeouts: { networkIdleMs: 2000, settleMs: 100 }, onContext: blockNonLoopback,
      });
      const bad = pass.findings.filter((f) => f.severity === 'critical' || f.severity === 'high');
      expect(bad.map((f) => `${f.target}: ${f.message}`), `width ${width}`).toEqual([]);
      expect(pass.warnings).toEqual([]);
    }
  });

  /**
   * A check that only records whether the page matched `prefers-color-scheme: dark` when the checks collected, so a
   * test can tell that the scheme it asked for was in force while axe ran (it reports nothing, so it never gates).
   */
  function colorSchemeProbe(): { check: CheckPlugin; seen: boolean[] } {
    const seen: boolean[] = [];
    const session: CheckSession = {
      setup: async () => {},
      collect: async (page) => {
        seen.push(await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches));
      },
      evaluate: async () => [],
    };
    return { check: { id: 'vitals', listener: false, create: () => session }, seen };
  }

  it('the report with every section has no serious or critical accessibility violations, light and dark, at 375 and 1440', async () => {
    for (const scheme of ['light', 'dark'] as const) {
      for (const width of [375, 1440]) {
        const probe = colorSchemeProbe();
        const pass = await runPagePass({
          browser, route: '/report', url: `${fixtureServer.url}/report.html`, width, checks: [probe.check, a11y], devServer: false,
          links: createLinkStatusCache(api), excludes: [], runDir: await makeTempDir('sj-rep-'), key: `rich@${scheme}@${width}`,
          timeouts: { networkIdleMs: 2000, settleMs: 100 },
          onContext: async (context) => {
            await blockNonLoopback(context);
            context.on('page', (p) => void p.emulateMedia({ colorScheme: scheme }));
          },
        });
        // the oracle for the axe assertions below: the page was in the scheme this case names when the checks ran
        expect(probe.seen, `${scheme} ${width}: the scheme the page matched when the checks collected`).toEqual([scheme === 'dark']);
        const bad = pass.findings.filter((f) => f.severity === 'critical' || f.severity === 'high');
        expect(bad.map((f) => `${f.target}: ${f.message}`), `${scheme} ${width}`).toEqual([]);
        expect(pass.warnings).toEqual([]);
      }
    }
  });

  it('the fixture report has no horizontal document scroll at 375 px', async () => {
    const { page, close } = await openFixture(375);
    try {
      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
      expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    } finally {
      await close();
    }
  });

  it('the wide findings table scrolls inside its own container at 375 px', async () => {
    const { page, close } = await openFixture(375);
    try {
      const region = page.getByRole('region', { name: 'Findings table' });
      const sizes = await region.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect(sizes.scroll).toBeGreaterThan(sizes.client);
      expect(await region.getAttribute('tabindex')).toBe('0');
    } finally {
      await close();
    }
  });

  it('the first gating finding is visible without scrolling at 375 px', async () => {
    const { page, close } = await openFixture(375);
    try {
      // a real report sorts gating first, then by severity, so the critical a11y finding is the first card
      const card = page.locator('.card').first();
      expect(await card.textContent()).toContain('image-alt');
      const box = await card.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(PHONE_HEIGHT);
    } finally {
      await close();
    }
  });

  it('follows prefers-color-scheme: a dark page background in dark mode, a light one otherwise', async () => {
    const brightness = async (scheme: 'light' | 'dark'): Promise<number> => {
      const { page, close } = await openFixture(375, scheme);
      try {
        return await page.evaluate(() => {
          const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!.map(Number);
          return (r! + g! + b!) / 3;
        });
      } finally {
        await close();
      }
    };
    expect(await brightness('light')).toBeGreaterThan(200);
    expect(await brightness('dark')).toBeLessThan(60);
  });
});
