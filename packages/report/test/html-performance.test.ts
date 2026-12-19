import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import type { NetworkPage, ReportExtras } from '../src/html/extras';
import { flagBox } from '../src/html/parts';
import { finding, report, tab } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const performanceOf = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'performance');

/** One panel of a tab: from its `<section>` to the end of that section. */
function panelOf(html: string, title: string): string {
  const start = html.indexOf(`<section aria-labelledby="h-${title.toLowerCase().replace(/\W+/g, '-')}">`);
  if (start === -1) throw new Error(`no panel "${title}"`);
  return html.slice(start, html.indexOf('</section>', start));
}
/** The rows of the first table body of a panel. */
function rowsOf(html: string): string[] {
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? '';
  return body.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
}
/** The markup inside each cell of a row, `th` and `td` alike. */
const cellsOf = (row: string): string[] => [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) => m[1] as string);

const auditsOf = (r: Report, extras?: ReportExtras): string => panelOf(performanceOf(r, extras), 'Audits (advisory)');
const budgetsOf = (r: Report, extras?: ReportExtras): string => panelOf(performanceOf(r, extras), 'Budgets');
const vitalsOf = (r: Report, extras?: ReportExtras): string => panelOf(performanceOf(r, extras), 'Vitals');

/** A `source: 'perf'` finding; `unit` is the unit of `actual` and `threshold`. Its id is made from what tells two of them apart. */
function perfFinding(ruleId: string, actual: number, threshold: number, unit: string, over: Partial<Finding> = {}): Finding {
  const id = `${ruleId}-${actual}-${over.route ?? 'r'}`.replace(/\W+/g, '_');
  return finding({ id, fingerprint: id.padEnd(64, '0'), source: 'perf', gating: false, severity: 'low', message: `${ruleId} ${actual} of ${threshold}`, details: { ruleId, actual, threshold, unit }, ...over });
}
const advice = (ruleId: string, over: Partial<Finding> = {}): Finding => perfFinding(ruleId, 614_400, 307_200, 'bytes', over);

function pass(route: string, viewport: number, metrics: PageResult['metrics'], over: Partial<PageResult> = {}): PageResult {
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics, ...over };
}
const withPages = (pages: PageResult[], findings: Finding[] = []): Report => report(findings, { pages });
const networkPage = (route: string, viewport: number, over: Partial<NetworkPage> = {}): NetworkPage => ({
  route, viewport, requestLog: `requests/x@${viewport}.json`, requests: 31, transferBytes: 1_153_434, failedCount: 0, failed: [], slowest: [],
  thirdParty: { requests: 0, transferBytes: 0, share: 0 }, ...over,
});

const GATE_LINE = 'Budgets gate the approved specs (perf.gateBudgets is on); the budgets of a draft spec never gate.';
const ADVISORY_LINE = 'Budgets are advisory (perf.gateBudgets is off).';
const DEV_SERVER_LINE = 'Budgets do not gate a --dev-server run.';

describe('the Performance tab, the Audits panel', () => {
  it('audits are grouped by rule, in the order they first appear, without suppressed findings', () => {
    const findings = [
      advice('large-js', { route: '/a' }),
      advice('heavy-page', { route: '/b' }),
      perfFinding('large-js', 409_600, 307_200, 'bytes', { route: '/c' }),
      advice('unused-js', { route: '/d', status: 'suppressed', gating: false }),
      finding({ source: 'overflow', details: { ruleId: 'not-a-perf-rule' } }),
    ];
    const rows = rowsOf(auditsOf(report(findings)));
    expect(rows).toHaveLength(2);
    const [first, second] = rows.map(cellsOf);
    expect(first?.[0]).toBe(`${flagBox('B', 'advisory')} <code>large-js</code>`);
    expect(first?.[1]).toBe('2');
    expect(second?.[0]).toBe(`${flagBox('B', 'advisory')} <code>heavy-page</code>`);
    expect(second?.[1]).toBe('1');
    // control: the suppressed audit and the finding of another check are in the report, and in no row
    const html = auditsOf(report(findings));
    expect(html).not.toContain('unused-js');
    expect(html).not.toContain('not-a-perf-rule');
  });

  it('the worst finding of an audit is the one furthest over its threshold', () => {
    const findings = [advice('large-js', { route: '/a' }), perfFinding('large-js', 409_600, 307_200, 'bytes', { route: '/b' })];
    const cells = cellsOf(rowsOf(auditsOf(report(findings)))[0] ?? '');
    expect(cells[3]).toBe('600 KB of 300 KB');
    // the band is drawn on the audit's own threshold: 614,400 over 307,200 puts the value past the range
    expect(cells[2]).toBe('<i style="width:41.7%"></i><b class="h" style="left:83.3%"></b>');
    // control: the order of the findings does not decide it
    const reversed = cellsOf(rowsOf(auditsOf(report([...findings].reverse())))[0] ?? '');
    expect(reversed[3]).toBe('600 KB of 300 KB');
  });

  it.each([
    ['ms', 1500, 1000, '1.5 s of 1.0 s'],
    ['percent', 61, 60, '61 % of 60 %'],
    ['ratio', 2.6, 4, '2.6x of 4x'],
    ['px', 1200, 900, '1200 px of 900 px'],
    ['count', 52, 40, '52 of 40'],
    ['score', 0.35, 0.25, '0.35 of 0.25'],
    ['bytes', 1_153_434, 307_200, '1.1 MB of 300 KB'],
  ])('each unit is written in its own form (%s)', (unit, actual, threshold, text) => {
    const cells = cellsOf(rowsOf(auditsOf(report([perfFinding('some-rule', actual, threshold, unit)])))[0] ?? '');
    expect(cells[3]).toBe(text);
  });

  it.each([
    ['no actual or threshold', { ruleId: 'large-js' }],
    ['a threshold of 0', { ruleId: 'large-js', actual: 5, threshold: 0, unit: 'count' }],
    ['a value that is not a number', { ruleId: 'large-js', actual: 'many', threshold: 40, unit: 'count' }],
  ])('a finding with %s has no Worst cell, no band and no NaN', (_label, details) => {
    const html = auditsOf(report([advice('large-js', { details })]));
    const cells = cellsOf(rowsOf(html)[0] ?? '');
    expect(cells[1]).toBe('1');
    expect(cells[2]).toBe('');
    expect(cells[3]).toBe('');
    expect(html).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('the Routes cell links the perf findings and counts the distinct routes', () => {
    const many = rowsOf(auditsOf(report([advice('large-js', { route: '/a' }), advice('large-js', { route: '/b' }), perfFinding('large-js', 1, 2, 'count', { route: '/a' })])));
    expect(cellsOf(many[0] ?? '')[4]).toBe('<a href="#findings" data-check="perf">2 routes</a>');
    const one = rowsOf(auditsOf(report([advice('large-js', { route: '/a' })])));
    expect(cellsOf(one[0] ?? '')[4]).toBe('<a href="#findings" data-check="perf">1 route</a>');
  });

  it('a run with no perf finding says so, and only advice counts', () => {
    const none = auditsOf(report([]));
    expect(none).toContain('<p>No performance advice in this run.</p>');
    expect(rowsOf(none)).toHaveLength(0);
    // a budget finding is not advice
    expect(auditsOf(report([perfFinding('budget-lcp', 2600, 2000, 'ms', { severity: 'medium' })]))).toContain('<p>No performance advice in this run.</p>');
    // control: one audit and the sentence is gone
    expect(auditsOf(report([advice('large-js')]))).not.toContain('No performance advice');
  });

  it('the panel says it is advice and never gating', () => {
    expect(auditsOf(report([advice('large-js')]))).toContain('<p class="muted">Advice from the perf check. Advisory only; never gating.</p>');
  });

  it('text from a finding is escaped', () => {
    const html = auditsOf(report([advice('<img src=x onerror=alert(1)>', { route: '/<script>' })]));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('a PASS run with advisory audits has no C flag', () => {
    const findings = Array.from({ length: 20 }, (_, i) => advice('large-js', { route: `/r${i}` }));
    const run = report(findings);
    expect(run.summary.exitCode).toBe(0);
    const html = performanceOf(run);
    expect(html).not.toContain('flag-c');
    // control: the audits are on the page, with their advisory flag
    expect(html).toContain('flag-b');
  });
});

describe('the Performance tab, the Budgets panel', () => {
  const specs = [{ route: '/products', budgets: { lcpMs: 100 } }];
  const at = (lcpMs: number, findings: Finding[] = [], extras: ReportExtras = { specs, perf: { heavyPageKb: 3072, gateBudgets: false } }): string =>
    performanceOf(report(findings, { pages: [{ ...report().pages[0]!, metrics: { lcpMs } }] }), extras);

  it('a budget row is flagged H when it is over and advisory, C when it gates, and not at the limit', () => {
    expect(at(100)).not.toMatch(/flag-[hc]/);
    expect(at(101)).toContain('flag-h');
    const gating = perfFinding('budget-lcp', 120, 100, 'ms', { gating: true, severity: 'medium' });
    expect(at(120, [gating])).toContain('<span class="flag flag-c" title="over a gating budget">');
    // control: the same finding that does not gate is an H, and the page of a run that does not gate has no C
    const advisory = perfFinding('budget-lcp', 120, 100, 'ms', { severity: 'medium' });
    expect(at(120, [advisory])).not.toContain('flag-c');
    expect(at(120, [advisory])).toContain('flag-h');
  });

  it('a budget row says the route, the budget, the value and the limit', () => {
    const rows = rowsOf(budgetsOf(report([], { pages: [{ ...report().pages[0]!, metrics: { lcpMs: 101 } }] }), { specs }));
    expect(rows).toHaveLength(1);
    const cells = cellsOf(rows[0] ?? '');
    expect(cells[0]).toBe('<code>/products</code>');
    expect(cells[1]).toBe('LCP');
    expect(cells[3]).toBe('101 ms');
    expect(cells[4]).toBe(flagBox('H', 'above the reference range'));
    expect(cells[5]).toBe('100 ms');
    // the band is drawn against the budget: 100 of 121.2 is the range, the value sits past it
    expect(cells[2]).toBe('<i style="width:82.5%"></i><b class="h" style="left:83.3%"></b>');
  });

  it('one row per route and budget key, in the order of the spec', () => {
    const run = withPages([pass('/a', 1440, { lcpMs: 900, cls: 0.2 }), pass('/b', 1440, { lcpMs: 3000, cls: 0 })]);
    const extras: ReportExtras = {
      specs: [
        { route: '/a', budgets: { requests: 40, cls: 0.1, lcpMs: 1000, transferKb: 2000 } },
        { route: '/b', purpose: 'a spec without a budget' },
      ],
      network: { pages: [networkPage('/a', 1440, { requests: 52, transferBytes: 1_153_434 })], notAnalyzed: [] },
    };
    const rows = rowsOf(budgetsOf(run, extras)).map(cellsOf);
    expect(rows.map((c) => [c[0], c[1], c[3], c[5]])).toEqual([
      ['<code>/a</code>', 'LCP', '900 ms', '1.0 s'],
      ['<code>/a</code>', 'CLS', '0.2', '0.1'],
      ['<code>/a</code>', 'Transfer', '1.1 MB', '2.0 MB'],
      ['<code>/a</code>', 'Requests', '52', '40'],
    ]);
    // within the limit: no flag. Over it: the flag is in that row only
    expect(rows.map((c) => c[4] !== '')).toEqual([false, true, false, true]);
  });

  it('a spec of a route the run did not visit has no budget row', () => {
    // the extras hold every spec of the project; a run that changed one route has a page pass for that route only
    const run = withPages([pass('/visited', 1440, { lcpMs: 900, cls: 0 })]);
    const specs = [{ route: '/elsewhere', budgets: { lcpMs: 500 } }, { route: '/visited', budgets: { lcpMs: 1000 } }];
    expect(rowsOf(budgetsOf(run, { specs })).map((r) => cellsOf(r)[0])).toEqual(['<code>/visited</code>']);
    // with no visited route among the specs, the table is empty and says so
    expect(budgetsOf(run, { specs: [{ route: '/elsewhere', budgets: { lcpMs: 500 } }] })).toContain('<p>No budgets are set for the routes of this run.</p>');
  });

  it('the value is the finding of that route, else the worst page width', () => {
    // a budget is checked at every width (checks.md): with no finding, no width is over, and the row shows the closest one
    const run = withPages([pass('/a', 375, { lcpMs: 95 }), pass('/a', 1440, { lcpMs: 90 }), pass('/a', 1920, { lcpMs: 2, cls: 0 }, { kind: 'flows' })]);
    const extras: ReportExtras = { specs: [{ route: '/a', budgets: { lcpMs: 100 } }] };
    expect(cellsOf(rowsOf(budgetsOf(run, extras))[0] ?? '')[3]).toBe('95 ms');
    expect(rowsOf(budgetsOf(run, extras)).join('')).not.toContain('flag-');
    // the widest alone is not what is shown: with the widths the other way round the worst is the wide one
    const wider = withPages([pass('/a', 375, { lcpMs: 90 }), pass('/a', 1440, { lcpMs: 95 })]);
    expect(cellsOf(rowsOf(budgetsOf(wider, extras))[0] ?? '')[3]).toBe('95 ms');
    // a finding of the route names the value the check saw
    const found = perfFinding('budget-lcp', 120, 100, 'ms', { route: '/a', severity: 'medium' });
    const withFinding = withPages(run.pages, [found]);
    expect(cellsOf(rowsOf(budgetsOf(withFinding, extras))[0] ?? '')[3]).toBe('120 ms');
    // a finding of another route does not
    const other = withPages(run.pages, [perfFinding('budget-lcp', 120, 100, 'ms', { route: '/other', severity: 'medium' })]);
    expect(cellsOf(rowsOf(budgetsOf(other, extras))[0] ?? '')[3]).toBe('95 ms');
  });

  it('the request budget shows the worst width of the request-log summary, not the first or the widest', () => {
    const run = withPages([pass('/a', 375, { lcpMs: 1 }), pass('/a', 1440, { lcpMs: 1 })]);
    const extras: ReportExtras = {
      specs: [{ route: '/a', budgets: { requests: 40 } }],
      network: { pages: [networkPage('/a', 375, { requests: 38 }), networkPage('/a', 1440, { requests: 12 })], notAnalyzed: [] },
    };
    expect(cellsOf(rowsOf(budgetsOf(run, extras))[0] ?? '')[3]).toBe('38');
  });

  it('the budget table says whether budgets gate', () => {
    const gating = perfFinding('budget-lcp', 120, 100, 'ms', { gating: true, severity: 'medium' });
    const text = (r: Report, extras?: ReportExtras): string => budgetsOf(r, extras);
    expect(text(report([]), { perf: { heavyPageKb: 3072, gateBudgets: true } })).toContain(GATE_LINE);
    expect(text(report([]), { perf: { heavyPageKb: 3072, gateBudgets: false } })).toContain(ADVISORY_LINE);
    // the config is the answer when it is known: a gating finding does not turn the line round
    expect(text(report([gating]), { perf: { heavyPageKb: 3072, gateBudgets: false } })).toContain(ADVISORY_LINE);
    expect(text(report([gating]), { perf: { heavyPageKb: 3072, gateBudgets: false } })).not.toContain(GATE_LINE);
    // unknown: a budget finding that gates says it
    expect(text(report([gating]))).toContain(GATE_LINE);
  });

  it('a --dev-server run says that budgets do not gate, whatever the config says', () => {
    const devRun = (): Report => ({ ...report([]), run: { ...report([]).run, devServer: true } });
    const on = { perf: { heavyPageKb: 3072, gateBudgets: true } };
    expect(budgetsOf(devRun(), on)).toContain(DEV_SERVER_LINE);
    expect(budgetsOf(devRun(), on)).not.toContain(GATE_LINE);
    // control: the same config on a run that is not a dev-server run says that budgets gate
    expect(budgetsOf(report([]), on)).toContain(GATE_LINE);
    expect(budgetsOf(report([]), on)).not.toContain(DEV_SERVER_LINE);
  });

  it.each([
    ['no finding and no extras', report([]), undefined],
    ['an advisory budget finding and no extras', report([perfFinding('budget-lcp', 120, 100, 'ms', { severity: 'medium' })]), undefined],
    ['an advisory budget finding and specs but no perf settings', report([perfFinding('budget-lcp', 120, 100, 'ms', { severity: 'medium' })]), { specs: [] }],
  ])('the budget table says neither sentence when it is unknown and nothing gates (%s)', (_label, run, extras) => {
    const html = budgetsOf(run, extras);
    expect(html).not.toContain(GATE_LINE);
    expect(html).not.toContain(ADVISORY_LINE);
  });

  it('without spec facts the budget rows come from the budget findings', () => {
    const rows = rowsOf(budgetsOf(report([perfFinding('budget-requests', 52, 40, 'count', { severity: 'medium' })])));
    expect(rows).toHaveLength(1);
    const cells = cellsOf(rows[0] ?? '');
    expect(cells[0]).toBe('<code>/products</code>');
    expect(cells[1]).toBe('Requests');
    expect(cells[3]).toBe('52');
    expect(cells[4]).toContain('flag-h');
    expect(cells[5]).toBe('40');
    expect(rows[0]).not.toContain('flag-c');
  });

  it('a budget with no measured value reads not measured or not recorded', () => {
    const run = report([], { pages: [{ ...report().pages[0]!, metrics: { lcpMs: null } }] });
    const extras: ReportExtras = { specs: [{ route: '/products', budgets: { lcpMs: 1000, requests: 40 } }] };
    const rows = rowsOf(budgetsOf(run, extras)).map(cellsOf);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.[1]).toBe('LCP');
    expect(rows[0]?.[3]).toBe('not measured');
    expect(rows[1]?.[1]).toBe('Requests');
    expect(rows[1]?.[3]).toBe('not recorded');
    expect(budgetsOf(run, extras)).not.toContain('flag-');
    expect(budgetsOf(run, extras)).not.toMatch(/\b0 KB\b|>0</);
  });

  it('no budgets, said two ways', () => {
    expect(budgetsOf(report([]), { specs: [] })).toContain('<p>No budgets are set for the routes of this run.</p>');
    expect(budgetsOf(report([]), { specs: [{ route: '/products', purpose: 'no budget here' }] })).toContain('<p>No budgets are set for the routes of this run.</p>');
    expect(budgetsOf(report([]))).toContain('<p>No budget results in this report.</p>');
    // control: a table has neither sentence
    const withRow = budgetsOf(report([]), { specs: [{ route: '/products', budgets: { requests: 40 } }] });
    expect(withRow).not.toContain('No budget');
  });
});

describe('the Performance tab, the Vitals panel', () => {
  it('a vitals row shows each vital with its unit, and not measured for a null', () => {
    const html = performanceOf(report());
    const rows = rowsOf(vitalsOf(report()));
    expect(rows).toHaveLength(1);
    const row = rows[0] ?? '';
    expect(row.startsWith('<tr data-w="375">')).toBe(true);
    expect(row).toContain('<td class="n">120 ms</td>');
    expect(row).toContain('<td class="n">0</td>');
    expect(row).toContain('<td class="n muted">not measured</td>');
    expect(row).toContain('<td class="n">5 ms</td>');
    expect(cellsOf(row)[0]).toBe('<code>/products</code>');
    expect(cellsOf(row)[1]).toBe('375');
    expect(html).not.toContain('null');
    expect(html).not.toContain('n/a');
  });

  it('a vital the page never reported is not measured, never 0', () => {
    const run = withPages([pass('/a', 375, { lcpMs: null, cls: null, inpMs: null, ttfbMs: null }), pass('/b', 375, {})]);
    const rows = rowsOf(vitalsOf(run));
    expect(rows).toHaveLength(2);
    // each row: LCP, CLS, INP and TTFB all read not measured, and no cell holds a number
    expect(rows.map((row) => row.match(/<td class="n muted">not measured<\/td>/g)?.length)).toEqual([4, 4]);
    expect(rows.map((row) => /<td class="n">/.test(row))).toEqual([false, false]);
  });

  it('the vitals have no band, and the panel names the reference ranges of the other tabs', () => {
    const html = vitalsOf(report());
    expect(html).not.toContain('class="b"');
    expect(html).toContain('<p class="muted">A value above its reference range has the H flag; the ranges are drawn on the Overview and Routes tabs.</p>');
  });

  it.each([
    ['LCP at the limit', { lcpMs: 2500 }, false],
    ['LCP over the limit', { lcpMs: 2501 }, true],
    ['CLS at the limit', { cls: 0.1 }, false],
    ['CLS over the limit', { cls: 0.11 }, true],
    ['INP, which has no reference', { inpMs: 90_000 }, false],
    ['TTFB, which has no reference', { ttfbMs: 90_000 }, false],
  ])('a vital above its range has the H flag in its row (%s)', (_label, metrics, flagged) => {
    const run = withPages([pass('/products', 375, { lcpMs: 100, cls: 0, inpMs: 10, ttfbMs: 10, ...metrics })]);
    const row = rowsOf(vitalsOf(run))[0] ?? '';
    expect(row.includes('flag-h')).toBe(flagged);
  });

  it('a vital over its own budget has the H flag, where the plain limit would not', () => {
    const run = withPages([pass('/products', 375, { lcpMs: 1500, cls: 0 })]);
    expect(rowsOf(vitalsOf(run, { specs: [{ route: '/products' }] }))[0]).not.toContain('flag-h');
    expect(rowsOf(vitalsOf(run, { specs: [{ route: '/products', budgets: { lcpMs: 1000 } }] }))[0]).toContain('flag-h');
  });

  it('a skipped pass and a flows pass have no vitals row', () => {
    const run = withPages([
      pass('/a', 375, { lcpMs: 100, cls: 0 }),
      pass('/b', 768, {}, { skipped: 'time', status: null }),
      pass('/c', 1440, { lcpMs: 100, cls: 0 }, { kind: 'flows' }),
    ]);
    const rows = rowsOf(vitalsOf(run));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('<code>/a</code>');
    expect(performanceOf(run).match(/<tr data-w="/g)).toHaveLength(1);
    // control: without the skip and the kind there would be three rows
    expect(rowsOf(vitalsOf(withPages([pass('/a', 375, {}), pass('/b', 768, {}), pass('/c', 1440, {})])))).toHaveLength(3);
  });

  it('a run with no page pass says no vitals were measured', () => {
    expect(vitalsOf(report([], { pages: [] }))).toContain('<p>No vitals were measured in this run.</p>');
    expect(vitalsOf(report([], { pages: [pass('/a', 375, {}, { skipped: 'time', status: null })] }))).toContain('<p>No vitals were measured in this run.</p>');
    expect(vitalsOf(report())).not.toContain('No vitals were measured');
  });

  it('the route of a pass is escaped', () => {
    const html = vitalsOf(withPages([pass('/<img src=x onerror=alert(1)>', 375, { lcpMs: 1, cls: 0 })]));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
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

  it('the four panels come in order, with one table label and one id each', () => {
    const base = report([advice('large-js'), perfFinding('budget-lcp', 2600, 2000, 'ms', { severity: 'medium' })]);
    const html = performanceOf({ ...base, pages: [{ ...base.pages[0]!, lighthouse }] }, { specs: [{ route: '/products', budgets: { lcpMs: 2000 } }] });
    const at = ['>Audits (advisory)</h2>', '>Budgets</h2>', '>Vitals</h2>', '>Lighthouse (advisory)</h2>'].map((h) => html.indexOf(h));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const ids = [...html.matchAll(/<h2 id="([^"]*)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const labels = [...html.matchAll(/role="region" aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(labels).toHaveLength(4);
    expect(new Set(labels).size).toBe(4);
  });

  it('a page with nothing to show has its three panels, the Lighthouse one only with a run', () => {
    const html = performanceOf(report([], { pages: [] }));
    for (const heading of ['>Audits (advisory)</h2>', '>Budgets</h2>', '>Vitals</h2>']) expect(html).toContain(heading);
    expect(html).not.toContain('Lighthouse');
  });
});

describe('the Performance tab of a crawl', () => {
  it('the Performance tab of a 300-route crawl stays within its share', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'performance')).toBeLessThan(TAB_BUDGET_KB.performance);
    expect(tab(html, 'performance').match(/<tr data-w="/g)).toHaveLength(900); // control: every page pass has its row
  });
});
