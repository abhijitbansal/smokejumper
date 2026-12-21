import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { HISTORY_MAX, TRENDS_MAX, type CompareExtras, type PreviousRun } from '../src/html/extras';
import { COMPARE_PART } from '../src/html/script-compare';
import { SCRIPT } from '../src/html/script';
import { dataValues, panelHints, tab, textOf } from './helpers';
import { busyRun, calmRun, compareOf, coveredCompare, fullCompare,historyOf, pageReport, pageRow, runId, trend } from './compare-fixture';
import { crawlExtras, crawlReport, REPORT_LIMIT_BYTES, tabKb } from './size-fixture';

const compareTab = (compare: CompareExtras): string => tab(renderHtml(pageReport(), { compare }), 'compare');
const performanceTab = (compare: CompareExtras | undefined, previous?: PreviousRun): string =>
  tab(renderHtml(pageReport(), { ...(compare === undefined ? {} : { compare }), ...(previous === undefined ? {} : { previous }) }), 'performance');
const historyOfTab = (html: string): string => /<section data-part="cmp-history"[\s\S]*?<\/section>/.exec(html)![0];
const rowsOf = (html: string): string[] => [...html.matchAll(/<tr[^>]*>(?:(?!<\/tr>)[\s\S])*<\/tr>/g)].map((m) => m[0]).filter((r) => r.includes('<th scope="row">'));

describe('the history of the Compare tab', () => {
  const html = compareTab(compareOf([calmRun(2)], { history: historyOf(3) }));

  it('is a table of the runs, newest first, with the result, Must fix, Should fix and the median LCP', () => {
    const text = textOf(historyOfTab(html));
    expect(text).toContain('Run Result Must fix Should fix Median LCP');
    expect(rowsOf(historyOfTab(html)).map(textOf)).toEqual([
      `2026-12-03 10:00 UTC ${runId(3)} This run Failed 0 0 2.0 s`,
      `2026-12-02 10:00 UTC ${runId(2)} Passed 1 2 2.1 s`,
      `2026-12-01 10:00 UTC ${runId(1)} Passed 2 4 2.2 s`,
    ]);
  });

  it('marks this run by a word and by a row of its own, and no other run', () => {
    expect(dataValues(historyOfTab(html), 'current')).toEqual(['1']);
    expect(historyOfTab(html).match(/This run<\/b>/g)).toHaveLength(1);
  });

  it('puts the runs in the order of their dates whatever the order of the data, and draws the oldest at the left of the line', () => {
    const shuffled = [...historyOf(4)].reverse();
    const page = historyOfTab(compareTab(compareOf([calmRun(2)], { history: shuffled })));
    expect(rowsOf(page).map((r) => /<code>([^<]*)<\/code>/.exec(r)![1])).toEqual([runId(4), runId(3), runId(2), runId(1)]);
    expect(page).toContain('Median LCP, oldest run first: 2.3 s, 2.2 s, 2.1 s, 2.0 s (this run).');
  });

  it('draws a run that has no median LCP as a blank and a gap in the line, never as a zero', () => {
    const page = historyOfTab(compareTab(compareOf([calmRun(2)], { history: historyOf(3, (i) => (i === 1 ? { medianLcpMs: null } : {})) })));
    expect(rowsOf(page).map(textOf)[1]).toBe(`2026-12-02 10:00 UTC ${runId(2)} Passed 1 2 not measured`);
    const line = /<path class="ln" d="([^"]*)"/.exec(page)![1]!;
    expect(line.match(/M/g)).toHaveLength(2); // the pen is lifted at the gap: two pieces, and no stroke across it
    expect(line).not.toContain('L');
    expect(page).toContain('Median LCP, oldest run first: 2.2 s, not measured, 2.0 s (this run).');
    expect(textOf(page)).not.toMatch(/\b0 ms\b/);
  });

  it('says in a line that there is none when no run has a median LCP, and draws no line', () => {
    const page = historyOfTab(compareTab(compareOf([calmRun(2)], { history: historyOf(3, () => ({ medianLcpMs: null })) })));
    expect(page).not.toContain('<svg');
    expect(textOf(page)).toContain(COPY.compare.history.figureNone);
  });

  it('gives the line a text equivalent: a role, a label and a title with the values, and a caption with the range', () => {
    const svg = /<svg class="spark"[\s\S]*?<\/svg>/.exec(historyOfTab(html))![0];
    expect(svg).toContain('role="img"');
    const label = /aria-label="([^"]*)"/.exec(svg)![1];
    expect(label).toBe('Median LCP, oldest run first: 2.2 s, 2.1 s, 2.0 s (this run).');
    expect(svg).toContain(`<title>${label}</title>`);
    expect(textOf(historyOfTab(html))).toContain('Median LCP of 3 runs, oldest at the left. Lowest 2.0 s, highest 2.2 s.');
  });

  it('marks this run on the line with a shape of its own, not a colour', () => {
    expect(historyOfTab(html)).toContain('<path class="cur"');
    expect(historyOfTab(html).match(/<circle/g)).toHaveLength(2);
  });

  it('says when the history was cut, and says nothing when it was not', () => {
    const cut = textOf(historyOfTab(compareTab(compareOf([calmRun(2)], { history: historyOf(3), historyCut: true }))));
    expect(cut).toContain(`Older runs are not listed: the history holds at most ${HISTORY_MAX} runs.`);
    expect(textOf(historyOfTab(html))).not.toContain('Older runs');
  });

  it('holds at most 20 runs, also when the data holds more', () => {
    const page = historyOfTab(compareTab(compareOf([calmRun(2)], { history: historyOf(HISTORY_MAX + 5) })));
    expect(rowsOf(page)).toHaveLength(HISTORY_MAX);
  });

  it('is left out when it holds this run alone, since a table of one run says nothing', () => {
    expect(compareTab(compareOf([calmRun(2)], { history: historyOf(1) }))).not.toContain('cmp-history');
    expect(compareTab(compareOf([calmRun(2)], { history: [] }))).not.toContain('cmp-history');
  });

  it('stands below the comparisons, under a heading and a hint', () => {
    const page = compareTab(compareOf([calmRun(2)], { history: historyOf(3) }));
    expect(page.indexOf('data-part="cmp-history"')).toBeGreaterThan(page.lastIndexOf('data-compare-run="'));
    expect(historyOfTab(page)).toContain('<h2 id="h-cmp-history">Earlier runs</h2><p data-part="hint">');
  });
});

describe('the trends on the Performance tab', () => {
  const states = [trend(1, { state: 'steady', values: [1500, 1500, 1500, 1500], current: 1500 }), trend(2, { state: 'faster', current: 900, values: [1500, 1500, 1500, 900] }), trend(3)];

  it('has no section when the page has no comparison at all', () => {
    expect(performanceTab(undefined)).not.toContain('perf-trends');
  });

  it('says in one line that no page has 3 earlier runs yet when the comparison has no trend', () => {
    const html = performanceTab(compareOf([calmRun(2)]));
    expect(textOf(/<div data-part="perf-trends">[\s\S]*?<\/section><\/div>/.exec(html)![0])).toContain(COPY.compare.trends.none);
    expect(html).not.toContain('<ul class="trends">');
  });

  it('lists the pages that are out of line first (slower, then faster), then the pages that are in line', () => {
    const html = performanceTab(compareOf([calmRun(2)], { trends: states, trendsTotal: 3 }));
    expect(dataValues(html, 'trend')).toEqual(['/shop/route-3@375', '/shop/route-2@375', '/shop/route-1@375']);
    expect(dataValues(html, 'state').filter((s) => ['slower', 'faster', 'steady'].includes(s))).toEqual(['slower', 'faster', 'steady']);
  });

  it('gives each page its metric, a small line, the median and this run in words', () => {
    const html = performanceTab(compareOf([calmRun(2)], { trends: [trend(3)], trendsTotal: 1 }));
    const row = /<li data-trend[\s\S]*?<\/li>/.exec(html)![0];
    expect(textOf(row)).toBe('/shop/route-3 at 375 px LCP Slower The last values, oldest first: 1.5 s, 1.6 s, 1.5 s, 3.1 s.LCP is 3.1 s in this run. The median of the earlier runs is 1.5 s, so this page is slower than its own history.');
    expect(row).toContain('<svg class="spark" role="img" aria-label="The last values, oldest first: 1.5 s, 1.6 s, 1.5 s, 3.1 s."');
  });

  it('writes each metric in its own unit: seconds, a bare layout shift, milliseconds and bytes', () => {
    const metrics = [
      trend(1, { metric: 'cls', values: [0.05, 0.05, 0.05, 0.31], median: 0.05, current: 0.31 }),
      trend(2, { metric: 'inp', values: [100, 110, 100, 640], median: 100, current: 640 }),
      trend(3, { metric: 'transfer', values: [1_000_000, 1_000_000, 1_000_000, 3_000_000], median: 1_000_000, current: 3_000_000 }),
    ];
    const text = textOf(performanceTab(compareOf([calmRun(2)], { trends: metrics, trendsTotal: 3 })));
    expect(text).toContain('CLS is 0.31 in this run. The median of the earlier runs is 0.05');
    expect(text).toContain('INP is 640 ms in this run. The median of the earlier runs is 100 ms');
    expect(text).toContain('Transfer is 2.9 MB in this run. The median of the earlier runs is 977 KB');
  });

  it('draws a value that is missing as a gap in the line and says "not measured" in the words, never a zero', () => {
    const html = performanceTab(compareOf([calmRun(2)], { trends: [trend(1, { values: [1500, null, 1500, 3100] })], trendsTotal: 1 }));
    expect(html).toContain('The last values, oldest first: 1.5 s, not measured, 1.5 s, 3.1 s.');
    expect(/<path class="ln" d="([^"]*)"/.exec(html)![1]!.match(/M/g)).toHaveLength(2);
  });

  it('tells a state by a word and a border, and says how many more pages there are when the list was cut', () => {
    const rows = Array.from({ length: TRENDS_MAX }, (_, i) => trend(i));
    const html = performanceTab(compareOf([calmRun(2)], { trends: rows, trendsTotal: 45 }));
    expect(html.match(/<li data-trend=/g)).toHaveLength(TRENDS_MAX);
    expect(textOf(html)).toContain('and 25 more, not listed');
    expect(html).toContain('class="tr-state tr-state-slower">Slower<');
  });

  it('stands above the change since the previous run, with a hint under its heading', () => {
    const html = performanceTab(compareOf([calmRun(2)], { trends: [trend(1)], trendsTotal: 1 }), previousOf(runId(2), 0));
    expect(html.indexOf('data-part="perf-trends"')).toBeLessThan(html.indexOf('data-part="perf-previous"'));
    expect(panelHints(html).panels).toBe(panelHints(html).hinted);
  });
});

function previousOf(ref: string, worseTotal: number): PreviousRun {
  return { ref, startedAt: '2026-12-02T10:00:00.000Z', how: 'group', compared: 3, worseTotal, worse: [], newPages: 0, gonePages: 0 };
}

describe('the faster pages beside the slower ones of the previous run', () => {
  it('lists the pages that got faster under the slower ones, from the comparison with the same run', () => {
    const html = performanceTab(compareOf([busyRun(2)]), previousOf(runId(2), 0));
    const faster = /<div data-part="perf-faster">[\s\S]*?<\/div>/.exec(html)![0];
    expect(textOf(faster)).toBe('Pages that got faster (1) /shop/route-7 at 375 px LCP 1.5 s, was 3.1 s; transfer 1.1 MB, was 2.4 MB');
    expect(html.indexOf('data-part="perf-faster"')).toBeGreaterThan(html.indexOf('data-part="perf-previous"'));
  });

  it('says in its hint that the faster pages follow the slower ones when it lists them, and speaks of the slower ones alone when it does not', () => {
    const hintOf = (html: string): string => textOf(/<div data-part="perf-previous">[\s\S]*?<p data-part="hint">([\s\S]*?)<\/p>/.exec(html)![1]!);
    expect(hintOf(performanceTab(compareOf([busyRun(2)]), previousOf(runId(2), 0)))).toBe(COPY.hint.previousFaster);
    expect(hintOf(performanceTab(compareOf([busyRun(2)]), previousOf(runId(2), 0)))).toContain('got faster');
    expect(hintOf(performanceTab(undefined, previousOf(runId(2), 0)))).toBe(COPY.hint.previous);
    expect(COPY.hint.previous).not.toContain('faster'); // control: the plain hint is for a panel with no faster list
  });

  it('says in a line that no page got faster, and says how many more are left out of a cut list', () => {
    expect(textOf(performanceTab(compareOf([calmRun(2)]), previousOf(runId(2), 0)))).toContain('No page got faster.');
    const cut = performanceTab(compareOf([calmRun(2, { faster: { rows: [pageRow(1)], total: 9 } })]), previousOf(runId(2), 0));
    expect(textOf(cut)).toContain('Pages that got faster (9)');
    expect(textOf(cut)).toContain('and 8 more, not listed');
  });

  it('lists none when no comparison is against the run of the panel', () => {
    expect(performanceTab(compareOf([busyRun(3)]), previousOf(runId(2), 0))).not.toContain('perf-faster');
    expect(performanceTab(undefined, previousOf(runId(2), 0))).not.toContain('perf-faster');
  });
});

describe('the script of the picker', () => {
  it('is part of the page script, which still holds no end of script and no comment opener', () => {
    expect(SCRIPT).toContain(COMPARE_PART);
    for (const text of [COMPARE_PART, SCRIPT]) {
      expect(text).not.toContain('</script');
      expect(text).not.toContain('<!--');
      expect(text).not.toContain('<script');
    }
  });

  it('compares the reference with the value of the select and never builds a selector from it', () => {
    expect(COMPARE_PART).toContain("run.getAttribute('data-compare-run') === cmpSelect.value");
    expect(COMPARE_PART).not.toMatch(/querySelector\([^)]*\+/);
    expect(COMPARE_PART).not.toMatch(/innerHTML|insertAdjacentHTML|eval\(|Function\(/);
  });

  it('puts the two words and the full name of the count on the tab when the choice changes', () => {
    expect(COMPARE_PART).toContain("getAttribute('data-count-label')");
    expect(COMPARE_PART).toContain("getAttribute('data-count-name')");
    expect(COMPARE_PART).toContain("setAttribute('aria-label', cmpLabel + ' ' + name)");
  });

  it('keeps the choice out of the state and the address, so no filter of another tab is touched', () => {
    expect(COMPARE_PART).not.toMatch(/\bstate\b|\bwrite\(|\brender\(|replaceState|location/);
    expect(SCRIPT).toContain('applyCompare();'); // shown once when the page loads, and again when the tab changes
  });
});

describe('the size of the report of a 300-route crawl with 10 full comparisons', () => {
  const html = renderHtml(crawlReport(), { ...crawlExtras(), compare: fullCompare() });
  const bytes = Buffer.byteLength(html, 'utf8');

  it('stays under 10 MiB (the limit of D361), with every comparison, the history and the trends at their caps', () => {
    expect(REPORT_LIMIT_BYTES).toBe(10 * 1024 * 1024);
    expect(bytes).toBeLessThan(REPORT_LIMIT_BYTES);
    expect(html.match(/data-compare-run="/g)).toHaveLength(10);
    expect(html.match(/<li data-trend=/g)).toHaveLength(TRENDS_MAX);
  });

  it('adds about 1.6 MiB: the Compare tab of 10 full comparisons is under 1.2 MiB, the charts add about 320 KB and the pages of the cards about 330 KB, as measured (5,906,937 bytes in all, 1,050 of them the style of what was checked, D419, and 985 KiB for the tab, 2026-12-21;the page of each size of a card without a marked picture added 72,972 bytes, 1.25 percent)', () => {
    expect(tabKb(html, 'compare')).toBeLessThan(1200);
    // of the whole, the Network tab at its worst (1,000 listed requests with the longest texts, D407) is about 2.2 MiB; the chart library
    // and its data (D415) are on a page with a comparison only; the blocks of the second and third page of each card of 3 pages (D414)
    expect(bytes).toBeLessThan(5_950_000);
  });

  it('writes the same bytes for the same report and comparison', () => {
    expect(renderHtml(crawlReport(), { ...crawlExtras(), compare: fullCompare() })).toBe(html);
  });

  it('stays under 10 MiB with what was checked at every cap too: 8,790,705 bytes in all and 3,801 KiB for the tab, 2,883,768 bytes more than without (2,121,200 of them the coverage of the runs, the rest the entries under the settings and the Checked column; D419, 2026-12-21)', () => {
    const covered = renderHtml(crawlReport(), { ...crawlExtras(), compare: coveredCompare() });
    expect(Buffer.byteLength(covered, 'utf8')).toBeLessThan(8_850_000);
    expect(tabKb(covered, 'compare')).toBeLessThan(3900);
    expect(covered.match(/data-part="cmp-coverage"/g)).toHaveLength(10);
  });
});
