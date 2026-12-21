import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { CHART_SCRIPT } from '../src/html/chart-script';
import { COPY } from '../src/html/copy';
import { csp, SCRIPT } from '../src/html/script';
import type { CompareExtras } from '../src/html/extras';
import { busyRun, calmRun, compareOf, HOSTILE, historyOf, pageReport, pageRow, runId, trend } from './compare-fixture';
import { pageScripts, tab, textOf } from './helpers';

const page = (compare?: CompareExtras): string => renderHtml(pageReport(), compare === undefined ? {} : { compare });
const trends = [trend(1), trend(2, { metric: 'transfer', values: [1e6, 1e6, 1e6, 3e6], median: 1e6, current: 3e6 })];
const full = (): CompareExtras => compareOf([busyRun(3), calmRun(2)], { history: historyOf(5), trends, trendsTotal: 2 });

/** The values of `script-src` of the policy of a page, unescaped. */
function allowed(html: string): string[] {
  const content = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)![1]!.replaceAll('&#39;', "'");
  return /script-src ([^;]*)/.exec(content)![1]!.split(' ');
}
const hashOf = (code: string): string => `'sha256-${createHash('sha256').update(code).digest('base64')}'`;
/** The canvases of a page as `kind: label`. */
const canvases = (html: string): Array<[string, string]> =>
  [...html.matchAll(/<canvas data-chart="([a-z]+)" role="img" aria-label="([^"]*)">/g)].map((m) => [m[1]!, m[2]!]);
const kinds = (html: string): string[] => canvases(html).map(([kind]) => kind);

describe('a page with something to draw', () => {
  const html = page(full());

  it('allows exactly its two scripts by their hashes, and nothing else runs', () => {
    const { code } = pageScripts(html);
    expect(code).toEqual([SCRIPT, CHART_SCRIPT]);
    expect(allowed(html)).toEqual(code.map(hashOf));
    expect(csp(true)).not.toMatch(/unsafe-eval|unsafe-hashes|connect-src|https?:/);
  });

  it('loosens the policy in the script hashes alone', () => {
    const without = csp(false).replace(/script-src [^;]*/, '');
    expect(csp(true).replace(/script-src [^;]*/, '')).toBe(without);
    expect(csp()).toBe(csp(false));
  });

  it('puts the chart script and its data after the page, so they do not hold back the first paint', () => {
    expect(html.indexOf(`<script>${CHART_SCRIPT}</script>`)).toBeGreaterThan(html.indexOf('</footer>'));
    expect(html.indexOf('id="sj-charts"')).toBeGreaterThan(html.indexOf('</footer>'));
  });

  it('has a chart for the problems, the median, the load time and size before and now, and one page over the runs', () => {
    expect(kinds(tab(html, 'compare'))).toEqual(['time', 'size', 'problems', 'median', 'page']); // the calm run has no chart of its own
  });

  it('draws nothing without the script: every chart block is hidden in the markup', () => {
    const holders = [...html.matchAll(/<div[^>]*data-chart-holder[^>]*>/g)].map((m) => m[0]);
    expect(holders.length).toBeGreaterThan(0);
    for (const holder of holders) expect(holder).toContain(' hidden');
  });

  it('gives each canvas a sentence with its numbers for a reader who cannot see it', () => {
    const byKind = Object.fromEntries(canvases(html).reverse());
    expect(byKind['problems']).toBe('Bar chart of problems in 5 runs. This run has 0 Must fix and 0 Should fix.');
    expect(byKind['median']).toBe('Line chart of the median load time, oldest run first: 2.4 s, 2.3 s, 2.2 s, 2.1 s, 2.0 s.');
    expect(byKind['time']).toBe('Load time (LCP), before and now: /shop/route-6 at 375 px 1.5 s before, 3.1 s now, slower; /shop/route-7 at 375 px 3.1 s before, 1.5 s now, faster.');
  });

  it('counts the runs that did not finish in the sentence of the problems chart', () => {
    const history = historyOf(3, (i) => (i === 1 ? { verdict: 'INCOMPLETE' } : {}));
    expect(Object.fromEntries(canvases(page(compareOf([calmRun(2)], { history }))))['problems']).toContain('1 run did not finish.');
  });

  it('offers each page and measure of the trends in a list with a label', () => {
    const compare = tab(html, 'compare');
    const select = /<select data-chart-select[^>]*>([\s\S]*?)<\/select>/.exec(compare)![1]!;
    expect([...select.matchAll(/<option value="(\d+)">([^<]*)<\/option>/g)].map((m) => [m[1], m[2]])).toEqual([
      ['0', '/shop/route-1 at 375 px, load time'],
      ['1', '/shop/route-2 at 375 px, transferred size'],
    ]);
    expect(compare).toContain(`<label for="cmp-page-pick">${COPY.compare.charts.pageLabel}</label><select data-chart-select id="cmp-page-pick">`);
  });

  it('marks the history so that the chart of the median can take the place of the small line', () => {
    expect(html).toContain('<section data-part="cmp-history" aria-labelledby="h-cmp-history">');
    expect(tab(html, 'compare')).toContain('class="cmp-figure" data-part="cmp-figure"'); // control: the small line stays in the markup, for print and no script
  });

  it('puts the page over the runs after the history panel, so that panel keeps its one table', () => {
    const compare = tab(html, 'compare');
    const history = /<section data-part="cmp-history"[\s\S]*?<\/section>/.exec(compare)![0];
    expect(history).not.toContain('data-chart-table');
    expect(compare.indexOf('data-chart-table')).toBeGreaterThan(compare.indexOf(history));
  });

  it('keeps the tables, which hold the numbers the charts draw', () => {
    const compare = tab(html, 'compare');
    expect(compare).toContain('<table class="m cmp-history">');
    expect(compare).toContain('data-cmp-list="slower"');
  });

  it('writes the same bytes for the same comparison', () => {
    expect(page(full())).toBe(html);
  });
});

describe('when nothing changed', () => {
  it('draws no empty chart of before and now, and says it in one sentence', () => {
    const compare = tab(page(compareOf([calmRun(2)], { history: historyOf(3) })), 'compare');
    expect(kinds(compare)).toEqual(['problems', 'median']);
    expect(textOf(compare).split(COPY.compare.charts.none)).toHaveLength(2);
  });

  it('says so for the one measure that did not change, and draws the other', () => {
    const slower = { rows: [pageRow(1, { changed: ['lcp'] as Array<'lcp'> })], total: 1 };
    const compare = tab(page(compareOf([calmRun(2, { slower })], { history: historyOf(3) })), 'compare');
    expect(kinds(compare).filter((k) => k === 'time' || k === 'size')).toEqual(['time']);
    expect(textOf(compare)).toContain(COPY.compare.charts.noneSize);
  });

  it('leaves the size out without a second sentence when the transfer was not compared', () => {
    const compare = tab(page(compareOf([calmRun(2, { transferCompared: false, slower: { rows: [pageRow(1)], total: 1 } })], { history: historyOf(3) })), 'compare');
    expect(textOf(compare)).not.toContain(COPY.compare.charts.noneSize);
    expect(textOf(compare)).toContain(COPY.compare.page.transferNotCompared);
  });
});

// A list of pages holds 20 at most, the biggest change of load time first: a page whose size changed most can be cut off it.
describe('when a list of pages was cut', () => {
  const said = 'The lists of pages are cut, biggest change of load time first, so a page with a large change of size can be missing here.';
  const compareTab = (slower: { rows: ReturnType<typeof pageRow>[]; total: number }, transferCompared = true): string =>
    tab(page(compareOf([calmRun(2, { slower, transferCompared })], { history: historyOf(3) })), 'compare');

  it.each<[string, number, number]>([
    ['one page more than it lists', 2, 1],
    ['every page listed', 1, 0],
  ])('says under the chart of size that a page can be missing: %s', (_name, total, times) => {
    const compare = compareTab({ rows: [pageRow(1, { changed: ['lcp', 'transfer'] })], total });
    expect(kinds(compare)).toContain('size');
    expect(textOf(compare).split(said)).toHaveLength(times + 1);
  });

  it('does not say that no size changed when the pages it lists did not', () => {
    const compare = compareTab({ rows: [pageRow(1, { changed: ['lcp'] })], total: 2 });
    expect(textOf(compare)).not.toContain(COPY.compare.charts.noneSize);
    expect(textOf(compare)).toContain(said);
  });

  it('says nothing about size when the transfer was not compared', () => {
    const compare = compareTab({ rows: [pageRow(1, { changed: ['lcp'] })], total: 2 }, false);
    expect(textOf(compare)).not.toContain(said);
    expect(kinds(compare)).toContain('time'); // control: the comparison is drawn
  });
});

describe('a page with nothing to draw', () => {
  it.each<[string, CompareExtras | undefined]>([
    ['no comparison', undefined],
    ['a comparison with no run and no history', compareOf([], { history: [] })],
    ['this run alone', compareOf([calmRun(1)], { history: historyOf(1) })],
  ])('carries no chart code, data or style: %s', (_name, compare) => {
    const html = page(compare);
    expect(pageScripts(html).code).toEqual([SCRIPT]);
    expect(allowed(html)).toEqual([hashOf(SCRIPT)]);
    expect(pageScripts(html).data).not.toHaveProperty('sj-charts');
    expect(html).not.toMatch(/sj-chart|data-chart|<canvas/);
  });
});

describe('text of a report in the charts', () => {
  const compare = compareOf([busyRun(2, { slower: { rows: [pageRow(1, { path: HOSTILE, route: HOSTILE })], total: 1 }, ref: `${runId(2)}` })], {
    history: historyOf(3, () => ({ startedAt: HOSTILE, ref: HOSTILE })), trends: [trend(1, { path: HOSTILE })], trendsTotal: 1,
  });
  const html = page(compare);

  it('cannot end the data block or make an element', () => {
    const { data } = pageScripts(html);
    expect(data['sj-charts']).not.toContain('<');
    expect(tab(html, 'compare')).not.toMatch(/<img|<script|onerror=alert\(1\)>/);
    expect(pageScripts(html).code).toEqual([SCRIPT, CHART_SCRIPT]); // no report text made a third script
  });

  it('is in the data as the text it is', () => {
    const data = JSON.parse(pageScripts(html).data['sj-charts']!) as { pairs: Array<{ time: Array<{ name: string }> }> };
    expect(data.pairs[0]!.time.map((p) => p.name)).toContain(HOSTILE);
  });
});

describe('the chart script', () => {
  it('holds no end of script, no comment opener and no script opener', () => {
    expect(CHART_SCRIPT).not.toMatch(/<\/script|<script/i);
    expect(CHART_SCRIPT).not.toContain('<!--');
  });

  it('never turns text into markup or code, and fetches nothing', () => {
    const own = CHART_SCRIPT.slice(CHART_SCRIPT.lastIndexOf('/* sj-charts */'));
    expect(own.length).toBeGreaterThan(500); // control: the part written here was found
    expect(own).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|Function\(|fetch\(|XMLHttpRequest|setTimeout\(\s*['"]/);
  });
});
