/**
 * The table of what the scan flagged: one row for a page and a kind, whatever the number of screen sizes (G1); the headline and
 * the Overview count those rows; what is said of the page visits is true with few pages (F5) and with a cut list (F10).
 */
import type { Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { report, tab, textOf } from './helpers';

type Stats = NonNullable<Report['analysisStats']>;
type Item = NonNullable<Stats['items']>[number];

const HEAVY = 'It transfers 488.3 KB. A typical page of this run transfers 1.0 KB.';
const item = (viewport: number, over: Partial<Item> = {}): Item => ({ id: `F${viewport}`, kind: 'outlier-transfer', route: '/pricing', viewport, message: HEAVY, ...over });
const stats = (items: Item[], over: Partial<Stats> = {}): Stats => ({ computedAt: '2026-12-21T10:00:00.000Z', passes: 15, flags: items.length, items, ...over });
const rendered = (analysisStats: Stats, over: Partial<Report> = {}): string => renderHtml(report([], { analysisStats, ...over }));
const anomalies = (items: Item[], over: Partial<Stats> = {}): string => tab(rendered(stats(items, over)), 'anomalies');

/** The cells of each row of the scan table, a paragraph of a cell as its own line. */
const rowsOf = (html: string): string[][] =>
  [...html.matchAll(/<tr data-part="scan-item"[^>]*>(.*?)<\/tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((cell) => textOf(cell[1]!.replaceAll('</p><p>', ' | '))),
  );

describe('one row for a page and a kind (G1)', () => {
  it('joins the screen sizes, and says a number once when they all say it', () => {
    const rows = rowsOf(anomalies([item(375), item(768), item(1440)]));

    expect(rows.map((cells) => cells.slice(1, 4))).toEqual([['/pricing', '375, 768 and 1440 px', HEAVY]]);
  });

  it('gives the numbers of each screen size when they differ', () => {
    const other = 'It transfers 500.0 KB. A typical page of this run transfers 2.0 KB.';

    const rows = rowsOf(anomalies([item(1440, { message: other }), item(375), item(768)]));

    expect(rows.map((cells) => cells.slice(2, 4))).toEqual([['375, 768 and 1440 px', `At 1440 px: ${other} | At 375 and 768 px: ${HEAVY}`]]);
  });

  it('keeps every request of one page and kind in its row', () => {
    const added = (path: string, viewport: number) => item(viewport, { kind: 'endpoint-new', message: `GET ${path} is requested now.` });

    const rows = rowsOf(anomalies([added('/a', 375), added('/b', 375), added('/a', 768), added('/b', 768)]));

    expect(rows.map((cells) => cells.slice(2, 4))).toEqual([['375 and 768 px', 'GET /a is requested now. | GET /b is requested now.']]);
  });

  it('keeps another page, and another kind, in a row of its own', () => {
    const rows = rowsOf(anomalies([item(375), item(375, { route: '/cart' }), item(375, { kind: 'outlier-transfer-low' })]));

    expect(rows.map((cells) => cells.slice(0, 2))).toEqual([
      ['Much heavier than your other pages', '/pricing'],
      ['Much heavier than your other pages', '/cart'],
      ['Much lighter than your other pages', '/pricing'],
    ]);
  });

  it('counts the rows in the headline and on the Overview, not the flags', () => {
    const html = rendered(stats([item(375), item(768), item(1440)]));

    for (const id of ['anomalies', 'overview']) expect(textOf(tab(html, id))).toContain('code flagged 1 thing to look at');
  });

  it('counts "at least" the rows when the report lists a part of the flags', () => {
    const html = rendered(stats([item(375), item(768), item(375, { route: '/cart' })], { flags: 120 }));

    for (const id of ['anomalies', 'overview']) expect(textOf(tab(html, id))).toContain('code flagged at least 2 things to look at');
  });
});

describe('what the tab says it read (F5)', () => {
  const page = (route: string, viewport: number): Report['pages'][number] =>
    ({ route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 1, metrics: { lcpMs: null, cls: 0, inpMs: null, ttfbMs: null }, requestLog: `requests/${route.slice(1)}@${viewport}.json` });
  const textWith = (pages: Report['pages']): string => textOf(tab(rendered(stats([], { passes: pages.length }), { pages }), 'anomalies'));
  const TOO_FEW = 'Pages were not compared with each other: that needs 5 pages at one screen width.';

  it('counts page visits', () => {
    expect(textWith([page('/a', 375)])).toContain('Read the numbers of 1 page visit.');
  });

  it.each([
    ['4 pages at each of two widths', [375, 768].flatMap((w) => [1, 2, 3, 4].map((n) => page(`/p${n}`, w)))],
    ['5 pages of which one was skipped', [1, 2, 3, 4].map((n) => page(`/p${n}`, 375)).concat({ ...page('/p5', 375), skipped: 'time' })],
  ])('says that pages were not compared with %s', (_name, pages) => {
    expect(textWith(pages)).toContain(TOO_FEW);
  });

  it('does not say so with 5 pages at one width', () => {
    expect(textWith([1, 2, 3, 4, 5].map((n) => page(`/p${n}`, 375)))).not.toContain(TOO_FEW);
  });
});

describe('a list that is cut (F10)', () => {
  it('names the command that shows them all, and no file that may not be there', () => {
    const text = textOf(anomalies([item(375)], { flags: 120 }));

    expect(text).toContain('The table covers the first 1 of 120 flagged numbers. To see them all, run smokejumper analyze --print on this run.');
    expect(text).not.toContain('stats.json');
  });
});
