/** The Review tab on a phone: every table row is a stacked block, so no words need a sideways scroll; a wide window keeps the table. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Locator, Page } from 'playwright';
import type { Report, ReviewFinding } from '@smokejumper/core';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { report } from '../../report/test/helpers';
import { writeReportFixture } from './report-fixture';

/** Words with no place to break: a phone must break them, not scroll to them. */
const ROUTE = `/${'r'.repeat(150)}`;
const LONG = 'w'.repeat(150);

const made = (name: string, severity: ReviewFinding['severity']): ReviewFinding =>
  ({
    route: ROUTE, category: 'wording', severity, confidence: 'high', viewport: 375, title: `${name} title ${LONG}`, detail: `${name} detail ${LONG}`,
    evidence: `${name} evidence ${LONG}`, suggestion: `${name} fix ${LONG}`, loss: `${name} loss ${LONG}`,
  }) as ReviewFinding;

const reviewed = (): Report =>
  report([], {
    judgments: [{ specId: 'cart', route: ROUTE, invariant: `cli invariant ${LONG}`, verdict: 'fail', reason: `cli reason ${LONG}`, evidence: {} }],
    review: {
      reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z', findings: [made('Leading', 'high'), made('Tiny', 'low')],
      judgments: [{ specId: 'cart', route: ROUTE, invariant: `agent invariant ${LONG}`, verdict: 'pass', reason: `agent reason ${LONG}`, evidence: `agent evidence ${LONG}` }],
    },
  });

describe('the tables of the Review tab', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-phone-'), reviewed(), {}) });
  });

  afterAll(async () => {
    await browser.close();
    await server?.close();
  });

  async function open(width: number): Promise<{ page: Page; close(): Promise<void> }> {
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: 'light' });
    await blockNonLoopback(context);
    const page = await context.newPage();
    await page.goto(`${server.url}/report.html#review`);
    await page.locator('#review summary', { hasText: 'Small things' }).click();
    return { page, close: () => context.close() };
  }

  /** How far each box of a table that is on screen scrolls sideways, and the document itself. */
  const scrolls = (page: Page): Promise<number[]> =>
    page.evaluate(() => [...document.querySelectorAll('#review .scroll'), document.documentElement].filter((box) => box.clientWidth > 0).map((box) => box.scrollWidth - box.clientWidth));

  const top = async (part: Locator): Promise<number> => (await part.filter({ visible: true }).boundingBox())!.y;
  const row = (page: Page, name: string): Locator => page.locator('#review tbody tr', { hasText: `${name} title` }).filter({ visible: true });

  it('need no sideways scroll on a phone, in any of the four', async () => {
    const { page, close } = await open(390);
    try {
      // the two tables of the AI's suggestions, the agent's verdicts and the judge's
      expect(await scrolls(page)).toEqual([0, 0, 0, 0, 0]);
    } finally {
      await close();
    }
  });

  it.each(['Leading', 'Tiny'])('stack a suggestion on a phone as title, route and kind, detail, loss, evidence, suggestion (%s)', async (name) => {
    const { page, close } = await open(390);
    try {
      const block = row(page, name);
      const tops: number[] = [];
      for (const text of [`${name} title`, ROUTE, 'wording · ', `${name} detail`, `${name} loss`, `${name} evidence`, `${name} fix`]) tops.push(await top(block.getByText(text)));
      expect(tops).toEqual([...tops].sort((a, b) => a - b));
      expect(new Set(tops).size).toBeGreaterThanOrEqual(6); // route and kind may share a line
      expect((await block.innerText()).split(`${name} fix`)).toHaveLength(2); // the suggestion is shown once
    } finally {
      await close();
    }
  });

  it('are still tables to a screen reader on a phone', async () => {
    const { page, close } = await open(390);
    try {
      const session = await page.context().newCDPSession(page);
      const { nodes } = await session.send('Accessibility.getFullAXTree');
      const count = (role: string): number => nodes.filter((n) => !n.ignored && n.role?.value === role).length;
      // four tables of one row each, five columns
      expect({ table: count('table'), columnheader: count('columnheader'), cell: count('cell') }).toEqual({ table: 4, columnheader: 20, cell: 20 });
    } finally {
      await close();
    }
  });

  it('stay tables in a wide window: one line of cells, and the suggestion beside its detail', async () => {
    const { page, close } = await open(1280);
    try {
      const cells = row(page, 'Leading').locator('td');
      const boxes = await cells.evaluateAll((all) => all.map((cell) => Math.round(cell.getBoundingClientRect().y)));
      expect(new Set(boxes).size).toBe(1);
      expect(await cells.nth(3).innerText()).toContain('Leading fix');
      expect(await cells.nth(4).innerText()).not.toContain('Leading fix');
      expect(await page.locator('#review thead').first().isVisible()).toBe(true);
    } finally {
      await close();
    }
  });
});
