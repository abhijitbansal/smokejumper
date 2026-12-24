/**
 * "On this page only" on a card of several elements of one page (D413, D472), in a browser. The oracle is the command the
 * reader would paste.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import type { Finding } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { finding, report } from '../../report/test/helpers';
import { writeReportFixture } from './report-fixture';

const A = 'aaaaaaaaaaa1';
const B = 'bbbbbbbbbbb2';
const ELSEWHERE = 'ccccccccccc3';
const RUN = '20261203-120000-abcd';

const member = (id: string, route: string): Finding =>
  finding({ id, fingerprint: id.padEnd(64, '0'), groupKey: 'f'.repeat(64), route, url: `http://localhost:3100${route}`, viewports: [375], selector: `.card-${id}`, evidence: {} });

describe('Ignore on this page only, on a card of several elements', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    const dir = await writeReportFixture(await makeTempDir('sj-rep-place-'), report([member(A, '/a'), member(B, '/a'), member(ELSEWHERE, '/b')]), {});
    server = await startServer({ dir });
  });

  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  it('names every element of the card on the page on screen, and none of another page', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await blockNonLoopback(context);
    const page = await context.newPage();
    try {
      await page.goto(`${server.url}/report.html#findings`);
      const card = page.locator(`#findings article[data-finding="${A}"]`);
      await card.locator('[data-ig="open"]').click();
      await card.locator('[data-ig="page"]').click();
      await page.locator('#ig-reason').fill('known');
      expect(await page.locator('[data-ig-cmd]').innerText()).toBe(`npx smokejumper ignore ${A} ${B} --run ${RUN} --reason "known"`);
      expect(await page.locator('[data-ig-count]').innerText()).toBe('2 findings chosen');
    } finally {
      await context.close();
    }
  });
});
