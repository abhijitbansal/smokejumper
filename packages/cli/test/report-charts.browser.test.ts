import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { CHART_COLOURS } from '../../report/src/html/chart-css';
import { busyRun, calmRun, compareOf, historyOf, pageReport, pageRow, runId, trend } from '../../report/test/compare-fixture';
import { writeReportFixture } from './report-fixture';

/**
 * The charts of the Compare tab in a real browser (D415): the canvases are drawn, they follow the picker, the page list and the Day
 * or Night switch, the page's own policy lets them run and nothing else, and the page without its script or on paper shows the
 * tables. A drawn canvas says so with `data-drawn`, which counts its drawings: the tests wait on it, never on time.
 */
describe('the charts of report.html in a browser', () => {
  let browser: Browser;
  let server: TestServer;

  const MB = 1024 * 1024;
  const sized = (i: number, then: number, now: number) =>
    pageRow(i, { before: { lcpMs: then, transferBytes: then * 1000 }, now: { lcpMs: now, transferBytes: now * 1000 }, changed: ['lcp', 'transfer'] });
  const compare = compareOf(
    [
      busyRun(5),
      busyRun(4, { slower: { rows: [sized(11, 1000, 9000), sized(12, 1000, 5000), sized(13, 1000, 3000)], total: 3 }, faster: { rows: [], total: 0 } }),
      calmRun(3),
    ],
    {
      history: historyOf(5, (i) => (i === 2 ? { verdict: 'INCOMPLETE', medianLcpMs: null } : {})),
      trends: [trend(1), trend(2, { metric: 'transfer', values: [MB, 2 * MB, MB, 6 * MB], median: MB, current: 6 * MB })],
      trendsTotal: 2,
    },
  );

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ dir: await writeReportFixture(await makeTempDir('sj-rep-charts-'), pageReport(), { compare }) });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  interface Opened {
    page: Page;
    errors: string[];
  }

  async function open(options: { width?: number; hash?: string; javaScriptEnabled?: boolean } = {}): Promise<Opened> {
    const { width = 1280, hash = '#compare', javaScriptEnabled } = options;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', ...(javaScriptEnabled === undefined ? {} : { javaScriptEnabled }) });
    await blockNonLoopback(context);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${server.url}/report.html${hash}`);
    return { page, errors };
  }
  const close = ({ page }: Opened): Promise<void> => page.context().close();

  const PROBLEMS = 'canvas[data-chart="problems"]';
  const PAGE = 'canvas[data-chart="page"]';
  const timeOf = (run: number): string => `[data-compare-run="${runId(run)}"] canvas[data-chart="time"]`;
  /** Waits until the canvas has been drawn at least `times` times. */
  const drawn = async (page: Page, selector: string, times = 1): Promise<void> => {
    await page.waitForFunction(([s, n]) => Number(document.querySelector(s as string)?.getAttribute('data-drawn') ?? 0) >= (n as number), [selector, times] as const);
  };
  const rgbOf = (hex: string): number[] => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  /** How many fully opaque pixels of the canvas have this colour (all of them without one). */
  const pixels = (page: Page, selector: string, hex?: string): Promise<number> =>
    page.locator(selector).evaluate((el, rgb) => {
      const canvas = el as HTMLCanvasElement;
      const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! > (rgb === null ? 0 : 250) && (rgb === null || rgb.every((v, at) => Math.abs(data[i + at]! - v) <= 2))) n++;
      }
      return n;
    }, hex === undefined ? null : rgbOf(hex));
  const picture = (page: Page, selector: string): Promise<string> => page.locator(selector).evaluate((el) => (el as HTMLCanvasElement).toDataURL());

  it('draws the problems of the runs in the colours of Must fix and Should fix, and every other chart of the tab', async () => {
    const opened = await open();
    const { page, errors } = opened;
    try {
      await drawn(page, PROBLEMS);
      expect(await pixels(page, PROBLEMS, CHART_COLOURS.day.must)).toBeGreaterThan(200);
      expect(await pixels(page, PROBLEMS, CHART_COLOURS.day.should)).toBeGreaterThan(200);
      for (const selector of ['canvas[data-chart="median"]', PAGE, timeOf(5), `[data-compare-run="${runId(5)}"] canvas[data-chart="size"]`]) {
        await drawn(page, selector);
        expect(await pixels(page, selector), selector).toBeGreaterThan(500);
        expect(await page.locator(selector).isVisible(), selector).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await close(opened);
    }
  });

  it('has a console that shows a refused script (control for the line above)', async () => {
    const opened = await open();
    const { page, errors } = opened;
    try {
      await drawn(page, PROBLEMS);
      await page.evaluate(() => {
        const script = document.createElement('script');
        script.textContent = 'window.sjRefused = true';
        document.body.appendChild(script);
      });
      await expect.poll(() => errors.join('\n')).toContain('Content Security Policy');
      expect(await page.evaluate(() => (window as unknown as { sjRefused?: boolean }).sjRefused)).toBeUndefined();
    } finally {
      await close(opened);
    }
  });

  it('moves no chart: not one is animated', async () => {
    const opened = await open();
    const { page } = opened;
    try {
      await drawn(page, PROBLEMS);
      await drawn(page, timeOf(5));
      const animations = await page.locator('canvas[data-drawn]').evaluateAll((canvases) =>
        canvases.map((c) => (window as unknown as { SJChart: { getChart(el: Element): { options: { animation: unknown } } } }).SJChart.getChart(c).options.animation));
      expect(animations).toEqual(Array(animations.length).fill(false));
      expect(animations.length).toBeGreaterThanOrEqual(4); // control: there are charts to look at
    } finally {
      await close(opened);
    }
  });

  it('draws a chart only when its tab is first shown', async () => {
    const opened = await open({ hash: '#overview' });
    const { page } = opened;
    try {
      expect(await page.locator(PROBLEMS).getAttribute('data-drawn')).toBeNull();
      await page.getByRole('tab', { name: /^Compare/ }).click();
      await drawn(page, PROBLEMS);
      expect(await pixels(page, PROBLEMS, CHART_COLOURS.day.must)).toBeGreaterThan(200);
    } finally {
      await close(opened);
    }
  });

  it('draws the chosen comparison when the choice of the run changes, and says in words when there is nothing to draw', async () => {
    const opened = await open();
    const { page, errors } = opened;
    try {
      await drawn(page, timeOf(5));
      expect(await page.locator(timeOf(4)).getAttribute('data-drawn')).toBeNull();
      await page.locator('#cmp-run').selectOption(runId(4));
      await drawn(page, timeOf(4));
      expect(await page.locator(timeOf(4)).isVisible()).toBe(true);
      expect(await page.locator(timeOf(5)).isVisible()).toBe(false);
      expect(await picture(page, timeOf(4))).not.toBe(await picture(page, timeOf(5)));
      await page.locator('#cmp-run').selectOption(runId(3));
      expect(await page.locator(`[data-compare-run="${runId(3)}"] canvas`).count()).toBe(0);
      expect(await page.locator(`[data-compare-run="${runId(3)}"] [data-part="cmp-chart-none"]`).isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close(opened);
    }
  });

  it('draws again in the colours of Night after the switch, and back in Day', async () => {
    const opened = await open();
    const { page, errors } = opened;
    try {
      await drawn(page, PROBLEMS);
      expect(await pixels(page, PROBLEMS, CHART_COLOURS.night.must)).toBe(0); // control
      await page.locator('[data-part="mode-toggle"]').click();
      await drawn(page, PROBLEMS, 2);
      expect(await pixels(page, PROBLEMS, CHART_COLOURS.night.must)).toBeGreaterThan(200);
      expect(await pixels(page, PROBLEMS, CHART_COLOURS.day.must)).toBe(0);
      await page.locator('[data-part="mode-toggle"]').click();
      await drawn(page, PROBLEMS, 3);
      expect(await pixels(page, PROBLEMS, CHART_COLOURS.day.must)).toBeGreaterThan(200);
      expect(errors).toEqual([]);
    } finally {
      await close(opened);
    }
  });

  it('draws the chosen page over the runs, with its numbers as a table', async () => {
    const opened = await open();
    const { page } = opened;
    try {
      await drawn(page, PAGE);
      const before = await picture(page, PAGE);
      const cells = (): Promise<string[]> => page.locator('[data-chart-table] tbody td:nth-child(2)').allTextContents();
      expect(await cells()).toEqual(['3.1 s', '1.5 s', '1.6 s', '1.5 s', 'not measured']); // newest first
      await page.locator('[data-chart-select]').selectOption('1');
      await drawn(page, PAGE, 2);
      expect(await picture(page, PAGE)).not.toBe(before);
      expect(await cells()).toEqual(['6.0 MB', '1.0 MB', '2.0 MB', '1.0 MB', 'not measured']);
      expect(await page.locator(PAGE).getAttribute('aria-label')).toContain('transferred size of /shop/route-2');
    } finally {
      await close(opened);
    }
  });

  it('writes the exact numbers and the date of the run in the tooltip of a bar', async () => {
    const opened = await open();
    const { page } = opened;
    try {
      await drawn(page, PROBLEMS);
      await page.locator(PROBLEMS).scrollIntoViewIfNeeded();
      const bar = await page.locator(PROBLEMS).evaluate((el) => {
        const chart = (window as unknown as { SJChart: { getChart(c: Element): { getDatasetMeta(i: number): { data: Array<{ x: number; y: number; base: number }> } } } }).SJChart.getChart(el);
        const last = chart.getDatasetMeta(1).data.at(-2)!;
        return { x: last.x, y: (last.y + last.base) / 2 };
      });
      await page.locator(PROBLEMS).hover({ position: bar });
      const said = await page.locator(PROBLEMS).evaluate((el) => {
        const chart = (window as unknown as { SJChart: { getChart(c: Element): { tooltip: { title: string[]; body: Array<{ lines: string[] }> } } } }).SJChart.getChart(el);
        return { title: chart.tooltip.title, lines: chart.tooltip.body.flatMap((b) => b.lines) };
      });
      expect(said).toEqual({ title: ['2026-12-04 10:00 UTC'], lines: ['Must fix: 1', 'Should fix: 2'] });
    } finally {
      await close(opened);
    }
  });

  it.each([390, 1280])('does not scroll the page sideways with every chart drawn at %i px', async (width) => {
    const opened = await open({ width });
    const { page } = opened;
    try {
      await drawn(page, PROBLEMS);
      await drawn(page, timeOf(5));
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      const box = (await page.locator(PROBLEMS).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.width).toBeGreaterThan(width / 2); // control: the chart has a size of its own, not a sliver
    } finally {
      await close(opened);
    }
  });

  it('follows the width of the window', async () => {
    const opened = await open();
    const { page } = opened;
    try {
      await drawn(page, PROBLEMS);
      const wide = (await page.locator(PROBLEMS).boundingBox())!.width;
      await page.setViewportSize({ width: 390, height: 900 });
      await expect.poll(async () => (await page.locator(PROBLEMS).boundingBox())!.width).toBeLessThan(wide / 2);
    } finally {
      await close(opened);
    }
  });

  it('gives the median of the runs its chart in place of the small line', async () => {
    const opened = await open();
    const { page } = opened;
    try {
      await drawn(page, 'canvas[data-chart="median"]');
      expect(await page.locator('[data-part="cmp-figure"]').isVisible()).toBe(false);
    } finally {
      await close(opened);
    }
  });

  it('shows the tables and the small line, and no chart, without the script', async () => {
    const opened = await open({ javaScriptEnabled: false });
    const { page } = opened;
    try {
      expect(await page.locator('canvas').first().isVisible()).toBe(false);
      expect(await page.locator('[data-chart-holder]').first().isVisible()).toBe(false);
      expect(await page.locator('[data-part="cmp-history"] table').isVisible()).toBe(true);
      expect(await page.locator('[data-part="cmp-figure"]').isVisible()).toBe(true);
      expect(await page.locator('[data-cmp-list="slower"]').first().isVisible()).toBe(true);
    } finally {
      await close(opened);
    }
  });

  it('prints the tables and the small line, and no chart', async () => {
    const opened = await open();
    const { page } = opened;
    try {
      await drawn(page, PROBLEMS);
      await page.emulateMedia({ media: 'print' });
      expect(await page.locator(PROBLEMS).isVisible()).toBe(false);
      expect(await page.locator('[data-part="cmp-history"] table').isVisible()).toBe(true);
      expect(await page.locator('[data-part="cmp-figure"] svg.spark').isVisible()).toBe(true);
    } finally {
      await close(opened);
    }
  });
});
