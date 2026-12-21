import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { COPY, whatToDo } from '../src/html/copy';
import type { ReportExtras } from '../src/html/extras';
import { dataValues, panelHints, PERF, report, tab, textOf } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';
import { performanceOf, loaded, rowsOf, cellsOf, vitalsOf, perfFinding, advice, pass, withPages, times, slow, performanceTab, problemTable } from './html-performance-shared';

describe('the Performance tab says the limits of the run, never fixed ones', () => {
  /** A slow finding judged by other limits than the defaults: the check writes the limit it used in `details.threshold`. */
  const judgedBy = (f: Finding, threshold: number): Finding => ({ ...f, details: { ...f.details, threshold } });
  /** The default limits written as a whole number of seconds (`2.5 s` and `4.5 s` are not them). */
  const FIXED = /(?<![\d.])(5|10) s\b/;
  /** The text of the whole tab. */
  const sentencesOf = (r: Report, extras?: ReportExtras): string => textOf(performanceTab(r, extras));

  it('names the limits the slow findings were judged by: a warn at 2 s and a fail at 4 s', () => {
    const run = report([
      judgedBy(slow('slow-load', 'warn', { route: '/a', actual: 3000 }), 2000),
      judgedBy(slow('slow-request', 'fail', { route: '/b', gating: true, actual: 4500 }), 4000),
    ]);
    const text = sentencesOf(run);
    expect(text).toContain('Over 2 s warns. Over 4 s on your own site fails the run.');
    expect(text).toContain('Pages and requests that took longer than 2 s.');
    expect(text).not.toMatch(FIXED);
  });

  it('a request still open past the fail limit says that limit, not 10 s', () => {
    const open = judgedBy(slow('slow-request', 'warn', { pending: true, actual: 5000 }), 4000);
    const text = sentencesOf(report([open]));
    expect(text).toContain('GET /api/feed did not finish within 4 s');
    expect(text).not.toContain('within 10 s');
  });

  it('a pending request is not the warn limit: the warn limit comes from the rows that finished', () => {
    const open = judgedBy(slow('slow-request', 'warn', { pending: true, actual: 5000, route: '/p' }), 4000);
    const done = judgedBy(slow('slow-request', 'warn', { actual: 2500, route: '/q' }), 2000);
    expect(sentencesOf(report([open, done]))).toContain('Over 2 s warns. Over 4 s on your own site fails the run.');
  });

  it('a run with no slow finding takes the limits from the config of the run', () => {
    const text = sentencesOf(report([advice('large-js')], loaded()), { perf: { ...PERF, slowWarnMs: 2000, slowFailMs: 4000 } });
    expect(text).toContain('No page or request took over 2 s.');
    expect(text).toContain('No page or request went over the fail limit of 4 s. Tips never fail the run.');
    expect(text).not.toMatch(FIXED);
  });

  it('a limit raised above the defaults is said as it is (a 15 s page with a fail limit of 20 s)', () => {
    const run = report([judgedBy(slow('slow-load', 'warn', { actual: 15_000 }), 5000)]);
    const text = sentencesOf(run, { perf: { ...PERF, slowFailMs: 20_000 } });
    expect(text).toContain('Over 5 s warns. Over 20 s on your own site fails the run.');
    expect(text).not.toContain('fail limit of 10 s');
  });

  it('the finding wins over the config of the render: a report drawn again with other limits still says what it was judged by', () => {
    const run = report([judgedBy(slow('slow-load', 'warn', { actual: 3000 }), 2000)]);
    expect(sentencesOf(run, { perf: { ...PERF, slowWarnMs: 7000 } })).toContain('Over 2 s warns.');
  });

  it('with no finding and no config of the run the sentences name no number of seconds', () => {
    const text = sentencesOf(report([advice('large-js')], loaded()));
    expect(text).toContain('No page or request went over the warn limit.');
    expect(text).toContain('No page or request went over the fail limit. Tips never fail the run.');
    expect(text).not.toMatch(FIXED);
  });

  it('the tip on the finding cards says no limit either (a budget that gates also fails a run)', () => {
    expect(whatToDo('perf', undefined)).not.toMatch(FIXED);
  });
});

describe('the Performance tab, how fast pages feel', () => {
  const lcpRun = (lcpMs: number | null, inpMs: number | null = null): Report =>
    withPages([pass('/products', 375, { lcpMs, cls: 0, inpMs, ttfbMs: 40 })]);
  const vitalsHtml = (r: Report, extras?: ReportExtras): string => performanceTab(r, extras);

  it('with no INP value the column is gone and a note says why', () => {
    const html = vitalsHtml(lcpRun(900));
    expect(dataValues(html, 'vital')).not.toContain('inp');
    expect(dataValues(html, 'part')).toContain('inp-note');
    expect(textOf(html)).toContain(COPY.performance.inpNote);
  });

  it('with an INP value the column is there, and there is no note (control)', () => {
    const html = vitalsHtml(lcpRun(900, 120));
    expect(dataValues(html, 'vital')).toContain('inp');
    expect(dataValues(html, 'part')).not.toContain('inp-note');
  });

  it.each([
    [1200, 'good'],
    [2500, 'good'],
    [2501, 'needs-work'],
    [3000, 'needs-work'],
    [4000, 'needs-work'],
    [4001, 'poor'],
    [5000, 'poor'],
  ] as const)('an LCP of %i ms reads %s', (lcpMs, word) => {
    const row = /<tr data-vital="lcp">[\s\S]*?<\/tr>/.exec(vitalsHtml(lcpRun(lcpMs)))?.[0] ?? '';
    expect(dataValues(row, 'band-word')).toEqual([word]);
  });

  it.each([
    ['cls', { cls: 0.1 }, 'good'],
    ['cls', { cls: 0.11 }, 'needs-work'],
    ['cls', { cls: 0.25 }, 'needs-work'],
    ['cls', { cls: 0.26 }, 'poor'],
    ['inp', { inpMs: 200 }, 'good'],
    ['inp', { inpMs: 201 }, 'needs-work'],
    ['inp', { inpMs: 500 }, 'needs-work'],
    ['inp', { inpMs: 501 }, 'poor'],
    ['ttfb', { ttfbMs: 800 }, 'good'],
    ['ttfb', { ttfbMs: 801 }, 'needs-work'],
    ['ttfb', { ttfbMs: 1800 }, 'needs-work'],
    ['ttfb', { ttfbMs: 1801 }, 'poor'],
  ] as const)('the %s vital with %o reads %s, at Google\'s limits', (key, metrics, word) => {
    const html = vitalsHtml(withPages([pass('/products', 375, { lcpMs: 100, cls: 0, inpMs: 10, ttfbMs: 10, ...metrics })]));
    const row = new RegExp(`<tr data-vital="${key}">[\\s\\S]*?</tr>`).exec(html)?.[0] ?? '';
    expect(dataValues(row, 'band-word')).toEqual([word]);
  });

  it('a vital row says its plain name, what it means and Google\'s limits, in the words of the copy', () => {
    const row = textOf(/<tr data-vital="lcp">[\s\S]*?<\/tr>/.exec(vitalsHtml(lcpRun(3000)))?.[0] ?? '');
    expect(row).toContain('LCP: main content shown');
    expect(row).toContain('How long until the biggest thing on the page (a headline or a picture) is on screen.');
    expect(row).toContain('Good: 2.5 s or less. Poor: over 4 s.');
    expect(row).toContain('3.0 s');
    expect(row).toContain('Needs work');
  });

  it('the value of a measure is the worst over the page passes, and every screen size has its value', () => {
    const run = withPages([pass('/a', 375, { lcpMs: 1100, cls: 0 }), pass('/a', 1440, { lcpMs: 2900, cls: 0 })]);
    const row = /<tr data-vital="lcp">[\s\S]*?<\/tr>/.exec(vitalsHtml(run))?.[0] ?? '';
    expect(textOf(row)).toContain('2.9 s');
    expect(dataValues(row, 'w')).toEqual(['375', '1440']);
    const at = [...row.matchAll(/<span class="pw" data-w="(\d+)">([^<]*)<\/span>/g)].map((m) => [m[1], m[2]]);
    expect(at).toEqual([['375', '375 px: 1.1 s'], ['1440', '1440 px: 2.9 s']]);
    // control: one screen size has nothing to compare, so it has no per-size line
    expect(dataValues(/<tr data-vital="lcp">[\s\S]*?<\/tr>/.exec(vitalsHtml(lcpRun(1100)))?.[0] ?? '', 'w')).toEqual([]);
  });

  it('a measure that no page pass has reads not measured, with no band word, and never 0', () => {
    const run = withPages([pass('/a', 375, { lcpMs: null, cls: null, inpMs: null, ttfbMs: null }), pass('/b', 375, {})]);
    const html = vitalsHtml(run);
    for (const key of ['lcp', 'cls', 'ttfb']) {
      const row = new RegExp(`<tr data-vital="${key}">[\\s\\S]*?</tr>`).exec(html)?.[0] ?? '';
      expect(textOf(row)).toContain(COPY.performance.notMeasured);
      expect(dataValues(row, 'band-word')).toEqual([]);
    }
    expect(html).not.toMatch(/\bNaN\b|undefined|>null</);
  });

  it('a TBT row is there only when a page pass measured it, with one limit pair and a word in every cell', () => {
    const without = vitalsHtml(lcpRun(900));
    expect(dataValues(without, 'vital')).not.toContain('tbt');
    const withTbt = vitalsHtml(withPages([pass('/a', 375, { lcpMs: 900, cls: 0, inpMs: null, ttfbMs: 40, tbtMs: 350 })]));
    const row = /<tr data-vital="tbt">[\s\S]*?<\/tr>/.exec(withTbt)?.[0] ?? '';
    expect(row).not.toBe('');
    expect(dataValues(row, 'band-word')).toEqual(['needs-work']);
    expect(row.match(/<td[^>]*><\/td>/g)).toBeNull();
    expect(textOf(row)).toContain('Good: 200 ms or less. Poor: over 600 ms.');
  });

  it('the vitals use Google\'s limits, not the budget of a spec (the Budgets panel has that)', () => {
    const run = withPages([pass('/products', 375, { lcpMs: 1500, cls: 0 })]);
    const row = /<tr data-vital="lcp">[\s\S]*?<\/tr>/.exec(vitalsHtml(run, { specs: [{ route: '/products', budgets: { lcpMs: 1000 } }] }))?.[0] ?? '';
    expect(dataValues(row, 'band-word')).toEqual(['good']);
  });

  it('the table lists the routes with a problem, and the rest are in a fold that counts them', () => {
    const run = withPages([pass('/slow', 375, { lcpMs: 5000, cls: 0, ttfbMs: 40 }), pass('/fine', 375, { lcpMs: 900, cls: 0, ttfbMs: 40 }), pass('/fine-too', 375, { lcpMs: 900, cls: 0, ttfbMs: 40 })]);
    const html = vitalsOf(run);
    const clean = /<details data-part="perf-clean">[\s\S]*?<\/details>/.exec(html)?.[0] ?? '';
    const rows = rowsOf(problemTable(html));
    expect(rows.map((r) => cellsOf(r)[0])).toEqual(['<code>/slow</code>']);
    expect(rows[0]).toContain('data-band-word="poor"');
    expect(textOf(clean)).toContain(COPY.performance.cleanFold(2));
    expect(clean).toContain('<code>/fine</code>');
    expect(clean).toContain('<code>/fine-too</code>');
    expect(clean).not.toContain('/slow');
  });

  it('with every route good there is no table of problems and the fold holds them all', () => {
    const html = vitalsOf(withPages([pass('/a', 375, { lcpMs: 900, cls: 0, ttfbMs: 40 })]));
    expect(problemTable(html)).toBe('');
    expect(textOf(html)).toContain(COPY.performance.cleanFold(1));
    // control: a route with a problem and no good one has the table and no fold
    const bad = vitalsOf(withPages([pass('/a', 375, { lcpMs: 9000, cls: 0, ttfbMs: 40 })]));
    expect(problemTable(bad)).not.toBe('');
    expect(textOf(bad)).toContain(COPY.performance.problemCaption(1));
    expect(bad).not.toContain('perf-clean');
  });

  it('a route is bad when any screen size is, and a measure that is not good is the worst of its sizes', () => {
    const run = withPages([pass('/a', 375, { lcpMs: 900, cls: 0, ttfbMs: 40 }), pass('/a', 1440, { lcpMs: 4500, cls: 0, ttfbMs: 40 })]);
    const rows = rowsOf(problemTable(vitalsOf(run)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('4.5 s');
    expect(rows[0]).toContain('data-band-word="poor"');
  });

  it('a crawl of one pattern route is counted and listed by URL', () => {
    const urlPass = (url: string, lcpMs: number): PageResult => ({ ...pass('/products/[id]', 375, { lcpMs, cls: 0, ttfbMs: 40 }), url });
    const run = withPages([urlPass('http://localhost:3100/products/1', 5000), urlPass('http://localhost:3100/products/2', 900)]);
    const html = vitalsOf(run);
    expect(textOf(html)).toContain(COPY.performance.cleanFold(1, 'URL'));
    expect(rowsOf(problemTable(html)).map((r) => cellsOf(r)[0])).toEqual(['<code>/products/1</code>']);
    expect(textOf(problemTable(html))).toContain(COPY.performance.problemCaption(1, 'URL'));
  });

  it('a skipped pass and a flows pass are not measured', () => {
    const run = withPages([
      pass('/a', 375, { lcpMs: 900, cls: 0 }),
      pass('/b', 768, { lcpMs: 99_000, cls: 0 }, { skipped: 'time', status: null }),
      pass('/c', 1440, { lcpMs: 99_000, cls: 0 }, { kind: 'flows' }),
    ]);
    const row = /<tr data-vital="lcp">[\s\S]*?<\/tr>/.exec(vitalsHtml(run))?.[0] ?? '';
    expect(dataValues(row, 'band-word')).toEqual(['good']);
    expect(textOf(row)).toContain('900 ms');
    // control: the same pass, not skipped and a page pass, is the worst
    const counted = withPages([pass('/a', 375, { lcpMs: 900, cls: 0 }), pass('/b', 768, { lcpMs: 99_000, cls: 0 })]);
    expect(dataValues(/<tr data-vital="lcp">[\s\S]*?<\/tr>/.exec(vitalsHtml(counted))?.[0] ?? '', 'band-word')).toEqual(['poor']);
  });

  it('a run with no page pass says no vitals were measured, and has no vital row', () => {
    const none = vitalsHtml(report([], { pages: [] }));
    expect(textOf(none)).toContain('No vitals were measured in this run.');
    expect(dataValues(none, 'vital')).toEqual([]);
    expect(dataValues(vitalsHtml(report([], { pages: [pass('/a', 375, {}, { skipped: 'time', status: null })] })), 'vital')).toEqual([]);
    // control: a page pass has them
    expect(dataValues(vitalsHtml(report()), 'vital').length).toBeGreaterThan(0);
  });

  it('the route of a pass is escaped', () => {
    const html = vitalsOf(withPages([pass('/<img src=x onerror=alert(1)>', 375, { lcpMs: 9000, cls: 0 })]));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('the Performance tab, the glossary', () => {
  it('is one fold that does not print, and names the four measures in plain words', () => {
    const html = performanceTab(report());
    const glossary = /<details data-part="glossary" class="([^"]*)">([\s\S]*?)<\/details>/.exec(html);
    expect(dataValues(html, 'part').filter((v) => v === 'glossary')).toHaveLength(1);
    expect(glossary?.[1].split(' ')).toContain('no-print');
    const text = textOf(glossary?.[2] ?? '');
    for (const name of ['LCP: main content shown', 'CLS: layout jumping', 'INP: reaction to a click', 'TTFB: server reply']) expect(text).toContain(name);
    expect(text).toContain(COPY.performance.glossaryNoPrint);
  });

  it('holds no vital row, so a measure that was not measured is not counted twice', () => {
    const glossary = /<details data-part="glossary"[\s\S]*?<\/details>/.exec(performanceTab(report()))?.[0] ?? '';
    expect(glossary).not.toBe('');
    expect(glossary).not.toContain('data-vital');
  });
});

describe('the Performance tab, the Lighthouse panel and the page of four panels', () => {
  const lighthouse = {
    formFactor: 'mobile' as const,
    scores: { performance: 0.61, accessibility: 1, bestPractices: null, seo: 0.9 },
    opportunities: [{ id: 'render-blocking-resources', title: 'Eliminate <b>render-blocking</b> resources', savingsMs: 900 }],
    report: 'lighthouse/a b@375.json',
  };

  it('the Lighthouse panel is unchanged, and links only a run path', () => {
    const base = report([]);
    const html = performanceOf({ ...base, pages: [{ ...base.pages[0]!, route: '/shop', lighthouse }] });
    expect(html).toContain('Lighthouse (advisory)');
    expect(html).toContain('<td>61</td><td>100</td><td>n/a</td><td>90</td>');
    expect(html).toContain('Eliminate &lt;b&gt;render-blocking&lt;/b&gt; resources (900 ms)');
    expect(html).toContain('<a href="lighthouse/a%20b@375.json">report</a>');
    expect(html).toContain('One Lighthouse run per route, not a median: scores vary between runs. Never gating.');
    // control: the same report without a Lighthouse entry has no such panel
    expect(performanceOf(base)).not.toContain('Lighthouse');
  });

  it.each(['../x.json', '/etc/x.json', 'https://example.test/x.json', 'a\\b.json'])('a Lighthouse report outside the run (%s) is no link', (outside) => {
    const base = report([]);
    const html = performanceOf({ ...base, pages: [{ ...base.pages[0]!, route: '/shop', lighthouse: { ...lighthouse, report: outside } }] });
    expect(html).toContain('Lighthouse (advisory)'); // control: the panel is drawn, only the link is not
    expect(html).not.toContain('>report</a>');
    expect(html).not.toContain('href="x.json"');
    expect(html).not.toContain('href="etc/x.json"');
    expect(html).not.toContain('href="https:');
  });

  it('the panels come in order, with one table label and one id each', () => {
    const base = report([advice('large-js'), perfFinding('budget-lcp', 2600, 2000, 'ms', { severity: 'medium' })]);
    const html = performanceOf({ ...base, pages: [{ ...base.pages[0]!, lighthouse }] }, { specs: [{ route: '/products', budgets: { lcpMs: 2000 } }] });
    const at = [`>${COPY.performance.slowTitle}</h2>`, `>${COPY.performance.vitalsTitle}</h2>`, '>Audits (advisory)</h2>', '>Budgets</h2>', '>Lighthouse (advisory)</h2>'].map((h) => html.indexOf(h));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const ids = [...html.matchAll(/<h2 id="([^"]*)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const labels = [...html.matchAll(/role="region" aria-label="([^"]*)"/g)].map((m) => m[1]);
    // the audits, the budgets, the measures, the routes with every measure good and the Lighthouse runs: each table has a label of its own
    expect(labels).toHaveLength(5);
    expect(new Set(labels).size).toBe(5);
  });

  it('a page with nothing to show has its panels, the Lighthouse one only with a run', () => {
    const html = performanceOf(report([], { pages: [] }));
    for (const heading of [`>${COPY.performance.slowTitle}</h2>`, `>${COPY.performance.vitalsTitle}</h2>`, '>Audits (advisory)</h2>', '>Budgets</h2>']) expect(html).toContain(heading);
    expect(html).not.toContain('Lighthouse');
  });
});

describe('the Performance tab, the change since the previous run', () => {
  const worse = { route: '/checkout', path: '/checkout', viewport: 375, lcpMs: { current: 2100, previous: 1500, delta: 600 }, transferBytes: null, flags: ['regression-lcp' as const] };
  const previous = { ref: 'pr-42/20261218-101500-a1b2', startedAt: '2026-12-18T10:15:00.000Z', how: 'group' as const, compared: 3, worseTotal: 1, worse: [worse], newPages: 0, gonePages: 0 };
  const previousOf = (previousRun: ReportExtras['previous']): string => tab(renderHtml(report(), { previous: previousRun }), 'performance');

  it('a page that got slower has a row that says by how much', () => {
    const html = previousOf(previous);
    expect(dataValues(html, 'previous-page')).toEqual(['/checkout@375']);
    expect(html).toContain('data-worse');
    expect(textOf(html)).toContain('LCP 2.1 s, up 0.6 s');
    expect(textOf(html)).toContain(COPY.performance.previousSummary({ compared: 3, worse: 1, newPages: 0, gonePages: 0 }));
  });

  it('names the run it was compared with and how it was picked', () => {
    expect(textOf(previousOf(previous))).toContain(COPY.performance.previousRun('pr-42/20261218-101500-a1b2', 'group', 'crawl'));
    const bySite = previousOf({ ...previous, how: 'command-and-base-url' });
    // the report of these tests is a crawl, and the sentence names the command of the run
    expect(textOf(bySite)).toContain(COPY.performance.previousRun('pr-42/20261218-101500-a1b2', 'command-and-base-url', 'crawl'));
    expect(textOf(bySite)).not.toContain('the previous run of this group'); // control: the sentence follows `how`
  });

  it('a page that got heavier says the size and the growth, and both changes are said when both are flagged', () => {
    const heavy = { ...worse, path: '/cart', lcpMs: null, transferBytes: { current: 1_468_006, previous: 1_078_886, delta: 389_120 }, flags: ['regression-transfer' as const] };
    const both = { ...worse, path: '/both', lcpMs: worse.lcpMs, transferBytes: heavy.transferBytes, flags: ['regression-lcp' as const, 'regression-transfer' as const] };
    const text = textOf(previousOf({ ...previous, worseTotal: 2, worse: [heavy, both] }));
    expect(text).toContain('transfer 1.4 MB, up 380 KB');
    expect(text).toContain('LCP 2.1 s, up 0.6 s; transfer 1.4 MB, up 380 KB');
  });

  it('a change that is not flagged is not said, whatever the numbers hold', () => {
    const quiet = { ...worse, path: '/quiet', transferBytes: { current: 900_000, previous: 800_000, delta: 100_000 }, flags: ['regression-lcp' as const] };
    expect(textOf(previousOf({ ...previous, worse: [quiet] }))).not.toContain('transfer');
  });

  it('with no page worse there is the summary and no row', () => {
    const html = previousOf({ ...previous, worseTotal: 0, worse: [] });
    expect(dataValues(html, 'part')).toContain('perf-previous');
    expect(dataValues(html, 'previous-page')).toEqual([]);
    expect(html).not.toContain('data-worse');
    expect(textOf(html)).toContain(COPY.performance.previousSummary({ compared: 3, worse: 0, newPages: 0, gonePages: 0 }));
  });

  it('over 20 worse pages the tab says how many more there are', () => {
    const rows = times(20, (i) => ({ ...worse, path: `/p${i}` }));
    const html = previousOf({ ...previous, worseTotal: 25, worse: rows });
    expect(dataValues(html, 'previous-page')).toHaveLength(20);
    expect(textOf(html)).toContain(COPY.performance.previousMore(5));
    // control: with every worse page listed there is no such line
    expect(textOf(previousOf({ ...previous, worseTotal: 20, worse: rows }))).not.toContain(COPY.performance.previousMore(0));
  });

  it.each(['no-earlier-run', 'outside-runs-dir', 'unreadable', 'no-pages'] as const)('{ none: %s } says why there is no comparison', (none) => {
    const html = previousOf({ none });
    expect(dataValues(html, 'part')).toContain('perf-previous-none');
    expect(dataValues(html, 'part')).not.toContain('perf-previous');
    expect(textOf(html)).toContain(COPY.performance.previousNone[none]);
  });

  it('without extras.previous the tab has neither part (control)', () => {
    const html = tab(renderHtml(report(), {}), 'performance');
    expect(dataValues(html, 'part')).not.toContain('perf-previous');
    expect(dataValues(html, 'part')).not.toContain('perf-previous-none');
    expect(dataValues(html, 'previous-page')).toEqual([]);
  });

  it('markup in the ref or the path of the earlier run is text', () => {
    const img = ['<img src=x ', 'onerror=alert(1)>'].join('');
    const html = previousOf({ ...previous, ref: img, worse: [{ ...worse, path: img }] });
    expect(html).not.toContain('<img src=x');
    expect(textOf(html)).toContain(img);
  });

  it('every panel of the section has a hint', () => {
    const { panels, hinted } = panelHints(previousOf(previous));
    expect(hinted).toBe(panels);
  });
});

describe('the Performance tab of a crawl', () => {
  it('the Performance tab of a 300-route crawl stays within its share', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'performance')).toBeLessThan(TAB_BUDGET_KB.performance);
    // control: every route has its row, in the fold of the routes with every measure good (a route is one row, whatever its screen sizes)
    const clean = /<details data-part="perf-clean">[\s\S]*?<\/details>/.exec(tab(html, 'performance'))?.[0] ?? '';
    expect(clean.match(/<tr>/g)).toHaveLength(300 + 1);
    expect(textOf(clean)).toContain(COPY.performance.cleanFold(300));
  });
});
