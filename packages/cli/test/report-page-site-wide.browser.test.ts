/**
 * The "Site-wide and platform" group of the Overview in a browser (D562): a row that fails the run is on the first screen, the
 * group opens with no script, and no page of it makes a phone scroll sideways.
 */
import type { Finding, Report } from '@smokejumper/core';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { referenceReport } from './reference-fixture';
import { writeReportFixture } from './report-fixture';
import { useWideFace } from './report-page-shared';

const LONG_ROUTE = '/account/settings/notifications-and-communication-preferences/email-digests';

/** One problem on every route of the reference run, and on one route with a long name. */
function everywhere(report: Report, key: string, over: Partial<Finding>): Finding[] {
  const routes = [LONG_ROUTE, ...new Set(report.pages.map((p) => p.route))];
  return routes.map((route, i): Finding => ({
    id: `${key}-${i}`, fingerprint: `${key}-${i}`.padEnd(64, '0'), groupKey: key, source: 'a11y', severity: 'high', status: 'new', gating: false,
    route, url: `http://localhost:3100${route}`, viewports: [375], message: 'A link has no name', selector: 'header > a.logo', details: { ruleId: 'link-name' }, evidence: {}, ...over,
  }));
}

const headers = (report: Report): Finding[] =>
  ['referrer-policy', 'x-content-type-options'].flatMap((subject) =>
    everywhere(report, subject, { source: 'security', severity: 'low', selector: undefined, message: `missing-headers: the document response has no ${subject}`, details: { ruleId: 'missing-headers', subject } }),
  );

describe('the Site-wide and platform group in a browser', () => {
  let browser: Browser;
  const servers = new Map<'failing' | 'advice', TestServer>();
  beforeAll(async () => {
    browser = await connectBrowser();
    const { report, extras } = referenceReport('buggy-shop');
    const failing = [...everywhere(report, 'logo', { gating: true, source: 'overflow', details: undefined }), ...headers(report)];
    for (const [name, added] of [['failing', failing], ['advice', headers(report)]] as const) {
      // the problem of every page is the only one that fails the first of them, so it is the first row of the list
      const kept = report.findings.filter((f) => name === 'advice' || !f.gating);
      const made = { ...report, findings: [...added, ...kept] };
      servers.set(name, await startServer({ dir: await writeReportFixture(await makeTempDir(`sj-site-${name}-`), made, extras) }));
    }
  });
  afterAll(async () => {
    await browser.close();
    for (const server of servers.values()) await server.close();
  });

  async function open(name: 'failing' | 'advice', width: number, height: number, options: { bypassCSP?: boolean; javaScriptEnabled?: boolean } = {}): Promise<Page> {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', ...options });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${servers.get(name)!.url}/report.html`);
    return page;
  }

  it.each([['1280', 1280, 800, false], ['390', 390, 844, false], ['390 in a wide fallback face', 390, 844, true]] as const)('at %s holds the verdict and its first row on the first screen when it fails the run', async (_label, width, height, wide) => {
    const page = await open('failing', width, height, { bypassCSP: wide });
    try {
      if (wide) await useWideFace(page);
      const first = page.locator('#overview [data-fix]').first();
      expect(await first.evaluate((li) => li.closest('[data-part]')?.getAttribute('data-part'))).toBe('fix-list'); // control: the row measured is of the list
      expect(await first.getAttribute('data-site')).toBe('every-page'); // control: and is a problem of every page
      for (const element of [page.locator('#overview [data-part="verdict"]'), first]) {
        const box = (await element.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(height);
      }
    } finally {
      await page.context().close();
    }
  });

  it.each(['failing', 'advice'] as const)('opens with no script and never scrolls a phone sideways (%s)', async (name) => {
    const page = await open(name, 375, 800, { javaScriptEnabled: false });
    try {
      // a problem of every page that fails the run is a row of the list, and one that does not is in the closed group
      const group = page.locator(`#overview [data-part="${name === 'failing' ? 'fix-list' : 'site-wide'}"]`);
      const long = group.getByText(LONG_ROUTE).first();
      expect(await long.isVisible(), 'closed at first').toBe(false);
      // outermost first: an inner fold has no place to be clicked while the one around it is closed
      for (const summary of await group.locator('summary').all()) if (await summary.isVisible()) await summary.click();
      for (const summary of await group.locator('details:not([open]) > summary').all()) if (await summary.isVisible()) await summary.click();
      expect(await long.isVisible(), 'the pages are under the row').toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    } finally {
      await page.context().close();
    }
  });
});
