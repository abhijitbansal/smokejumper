import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { COPY, whatToDo } from '../src/html/copy';
import type { NetworkPage, ReportExtras } from '../src/html/extras';
import { flagBox } from '../src/html/parts';
import { dataValues, finding, panelHints, PERF, report, tab, textOf } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const performanceOf = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'performance');

/** The pages of the default report with a page load time: the run measured how fast its pages load (the default pages have none, as a 0.2 report). */
const loaded = (): Partial<Report> => ({ pages: report().pages.map((p) => ({ ...p, metrics: { ...p.metrics, loadMs: 800 } })) });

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
const vitalsOf = (r: Report, extras?: ReportExtras): string => panelOf(performanceOf(r, extras), COPY.performance.vitalsTitle);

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

const BASE_URL = 'http://localhost:3100';
const times = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
/** An advisory `large-js` tip; `i` makes its id, so a run of them has no two alike. */
const perfTip = (over: Partial<Finding> = {}, i = 0): Finding => perfFinding('large-js', 614_400, 307_200, 'bytes', { id: `tip${i}`, fingerprint: `tip${i}`.padEnd(64, '0'), ...over });

interface SlowOver {
  route?: string;
  gating?: boolean;
  pending?: boolean;
  /** the request went to another origin than `run.baseURL` */
  otherSite?: boolean;
  /** the address of the request, when it is neither the app's own nor `otherSite` (an own API origin, `perf.apiOrigins`) */
  url?: string;
  viewports?: number[];
  actual?: number;
}
const SLOW_LIMIT_MS = { warn: 5000, fail: 10_000 } as const;
const SLOW_ACTUAL_MS = { warn: 6200, fail: 12_400 } as const;

/** A `slow-load` or `slow-request` finding in the form the perf check writes it (`packages/checks/src/perf-audits.ts`): the band, the time and the limit in ms, the page's URL on the finding, the request's URL in `details.url`. */
function slow(rule: 'slow-load' | 'slow-request', band: 'warn' | 'fail', over: SlowOver = {}): Finding {
  const route = over.route ?? '/products';
  // another site is judged past the fail limit and only warns: the check says so in its message (perf-audits.ts:242)
  const actual = over.actual ?? (over.otherSite === true ? SLOW_ACTUAL_MS.fail : SLOW_ACTUAL_MS[band]);
  const threshold = over.pending === true ? SLOW_LIMIT_MS.fail : SLOW_LIMIT_MS[band];
  const seconds = (ms: number): string => `${Number((ms / 1000).toFixed(1))} s`;
  const elsewhere = over.otherSite === true ? '; another site, so it does not fail the run' : '';
  const message =
    rule === 'slow-load'
      ? `Page took ${seconds(actual)} to load (over ${seconds(threshold)})`
      : over.pending === true
        ? `GET /api/feed did not finish within ${seconds(threshold)}`
        : `GET /api/feed took ${seconds(actual)} (over ${seconds(threshold)}${elsewhere})`;
  const requestUrl = over.url ?? (over.otherSite === true ? 'https://cdn.example.test/feed' : `${BASE_URL}/api/feed`);
  const id = `${rule}-${band}-${route}-${over.pending === true ? 'p' : 'f'}${over.otherSite === true ? 'o' : 'w'}`.replace(/\W+/g, '_');
  return finding({
    id, fingerprint: id.padEnd(64, '0'), source: 'perf', route, url: `${BASE_URL}${route}`, viewports: over.viewports ?? [375],
    gating: over.gating ?? false, severity: band === 'fail' ? 'high' : 'medium', message,
    details: { ruleId: rule, band, actual, threshold, unit: 'ms', ...(rule === 'slow-request' ? { url: requestUrl } : {}), ...(over.pending === true ? { pending: true } : {}) },
  });
}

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

  it('a slow page or request is a row of the slow panel and not an audit, which would read as advice that never gates', () => {
    const findings = [slow('slow-load', 'fail', { gating: true }), slow('slow-request', 'warn'), advice('large-js')];
    const rows = rowsOf(auditsOf(report(findings)));
    expect(rows).toHaveLength(1);
    expect(cellsOf(rows[0] ?? '')[0]).toContain('large-js');
    expect(auditsOf(report(findings))).not.toMatch(/slow-load|slow-request/);
    // control: the same findings are rows of the slow panel
    expect(dataValues(performanceOf(report(findings)), 'slow').sort()).toEqual(['load', 'request']);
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
  const at = (lcpMs: number, findings: Finding[] = [], extras: ReportExtras = { specs, perf: PERF }): string =>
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
    expect(text(report([]), { perf: { ...PERF, gateBudgets: true } })).toContain(GATE_LINE);
    expect(text(report([]), { perf: PERF })).toContain(ADVISORY_LINE);
    // the config is the answer when it is known: a gating finding does not turn the line round
    expect(text(report([gating]), { perf: PERF })).toContain(ADVISORY_LINE);
    expect(text(report([gating]), { perf: PERF })).not.toContain(GATE_LINE);
    // unknown: a budget finding that gates says it
    expect(text(report([gating]))).toContain(GATE_LINE);
  });

  it('a --dev-server run says that budgets do not gate, whatever the config says', () => {
    const devRun = (): Report => ({ ...report([]), run: { ...report([]).run, devServer: true } });
    const on = { perf: { ...PERF, gateBudgets: true } };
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

/** The verdict block of the tab: from its element to the end of its `<div>`. */
function verdictBlock(html: string): string {
  const found = /<div data-part="perf-verdict"[^>]*>[\s\S]*?<\/div>/.exec(html);
  if (found === null) throw new Error('no perf-verdict in the tab');
  return found[0];
}
const performanceTab = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'performance');

/** The start of the sentence that says nothing went over the fail limit, whatever limit it names. */
const NOTHING_OVER = 'No page or request went over the fail limit';

describe('the Performance tab, the verdict', () => {
  it('the verdict counts findings and adds up', () => {
    const findings = [slow('slow-load', 'fail', { route: '/a', gating: true }), ...times(9, (i) => perfTip({ route: `/r${i % 8}` }, i))];
    const html = performanceTab(report(findings));
    expect(dataValues(html, 'part').filter((v) => v === 'perf-verdict')).toHaveLength(1);
    expect(textOf(verdictBlock(html))).toContain('1 limit exceeded, 9 tips, on 9 routes');
    expect(textOf(verdictBlock(html))).toContain(COPY.performance.verdict({ exceeded: 1, tips: 9, routes: 9 }));
  });

  it('a finding that is ignored, and a finding of another check, are in no count', () => {
    const findings = [perfTip({ route: '/x' }, 0), perfTip({ route: '/y', status: 'suppressed' }, 1), finding({ source: 'overflow', route: '/z' })];
    expect(textOf(verdictBlock(performanceTab(report(findings))))).toContain('0 limits exceeded, 1 tip, on 1 route');
  });

  it('a vitals finding is a tip, and a budget finding that gates is a limit exceeded', () => {
    const vitals = finding({ id: 'v1', fingerprint: 'v1'.padEnd(64, '0'), source: 'vitals', gating: false, severity: 'medium', route: '/v' });
    const budget = perfFinding('budget-lcp', 2600, 2000, 'ms', { gating: true, severity: 'medium', route: '/b' });
    expect(textOf(verdictBlock(performanceTab(report([vitals, budget]))))).toContain('1 limit exceeded, 1 tip, on 2 routes');
  });

  it('a run with nothing over a limit says no page or request went over the fail limit, and the block is ok', () => {
    const block = verdictBlock(performanceTab(report([perfTip()], loaded())));
    expect(textOf(block)).toContain(COPY.performance.verdictOk(undefined));
    expect(textOf(block)).not.toContain(COPY.performance.verdictBad);
    expect(block).toContain('data-state="ok"');
  });

  it('a run that recorded no page load time does not say that nothing went over a limit (the Overview says "not measured" for the same run)', () => {
    const block = textOf(verdictBlock(performanceTab(report([perfTip()]))));
    expect(block).not.toContain(NOTHING_OVER);
    expect(block).toContain(COPY.performance.verdict({ exceeded: 0, tips: 1, routes: 1 })); // the counts of findings are true either way
    expect(textOf(performanceTab(report([perfTip()])))).toContain(COPY.performance.slowNotMeasured);
    expect(textOf(performanceTab(report([perfTip()])))).not.toContain('No page or request');
  });

  it('a slow page that fails the run says the run fails, and the block is bad', () => {
    const block = verdictBlock(performanceTab(report([slow('slow-load', 'fail', { gating: true })])));
    expect(textOf(block)).toContain(COPY.performance.verdictBad);
    expect(textOf(block)).not.toContain(NOTHING_OVER);
    expect(block).toContain('data-state="bad"');
  });

  it('a fail-band slow page that does not gate (a dev server) claims neither that nothing went over the limit nor that the run fails', () => {
    const block = textOf(verdictBlock(performanceTab(report([slow('slow-load', 'fail', { gating: false })]))));
    expect(block).not.toContain(NOTHING_OVER);
    expect(block).not.toContain(COPY.performance.verdictBad);
    expect(block).toContain(COPY.performance.verdict({ exceeded: 0, tips: 1, routes: 1 }));
  });

  it('a budget that gates is a limit exceeded, but it does not say that a page or request went over the fail limit', () => {
    const block = textOf(verdictBlock(performanceTab(report([perfFinding('budget-lcp', 2600, 2000, 'ms', { gating: true, severity: 'medium' })]))));
    expect(block).toContain('1 limit exceeded');
    expect(block).not.toContain(COPY.performance.verdictBad);
    expect(block).not.toContain(NOTHING_OVER);
  });

  it('the tab no longer says that no performance finding fails a run, and says what does', () => {
    const run = report([slow('slow-load', 'fail', { gating: true }), slow('slow-request', 'warn'), advice('large-js')]);
    const text = textOf(performanceTab(run, { perf: { ...PERF, gateBudgets: true } }));
    expect(text).not.toMatch(/never (gates|fails)|no .* fails a run/i);
    expect(text).toContain('Over 10 s on your own site fails the run');
    // control: the pattern reads the sentences the old tab had
    expect('Nothing here never fails a run; no performance finding fails a run').toMatch(/never (gates|fails)|no .* fails a run/i);
  });
});

describe('the Performance tab, slow pages and requests', () => {
  const slowOf = (findings: Finding[], run?: Partial<Report>): string => performanceTab(report(findings, run));

  it('a slow request sits under the slow load of its page', () => {
    const html = slowOf([slow('slow-load', 'fail', { route: '/a' }), slow('slow-request', 'fail', { route: '/a' })]);
    expect(dataValues(html, 'slow')).toEqual(['load', 'request']);
    expect(html.match(/data-under-load/g)).toHaveLength(1);
    // the request is inside the element of the load
    const load = /<li data-slow="load"[\s\S]*?<\/li><\/ul><\/li>/.exec(html)?.[0] ?? '';
    expect(load).toContain('data-slow="request"');
  });

  it('a slow request of another page than the slow load is not put under it', () => {
    const html = slowOf([slow('slow-load', 'fail', { route: '/a' }), slow('slow-request', 'fail', { route: '/b' })]);
    expect(dataValues(html, 'slow').sort()).toEqual(['load', 'request']);
    expect(html).not.toContain('data-under-load');
  });

  it('a slow request of the same page at another screen size is not put under the slow load', () => {
    const html = slowOf([slow('slow-load', 'fail', { route: '/a', viewports: [375] }), slow('slow-request', 'fail', { route: '/a', viewports: [1440] })]);
    expect(dataValues(html, 'slow').sort()).toEqual(['load', 'request']);
    expect(html).not.toContain('data-under-load');
  });

  it('a slow request with no slow load stands alone', () => {
    const html = slowOf([slow('slow-request', 'warn', { route: '/b' })]);
    expect(dataValues(html, 'slow')).toEqual(['request']);
    expect(html).not.toContain('data-under-load');
  });

  it('a slow request with no slow load is a top row of the list, with its page, and not a nested one', () => {
    const html = slowOf([slow('slow-request', 'warn', { route: '/b' })]);
    const row = /<ul class="slowlist">(<li data-slow="request" data-band="warn"[\s\S]*?<\/li>)<\/ul>/.exec(html)?.[1] ?? '';
    expect(row).toContain('/b');
    expect(textOf(row)).toContain('GET /api/feed took 6.2 s (over 5 s)');
    expect(row).not.toContain('class="nest"');
    // control: a request under a slow load is inside the nested list, not a top row
    const nested = slowOf([slow('slow-load', 'fail', { route: '/a' }), slow('slow-request', 'fail', { route: '/a' })]);
    expect(/<ul class="slowlist"><li data-slow="request"/.test(nested)).toBe(false);
  });

  it.each([
    [{ pending: true }, 'data-pending'],
    [{ otherSite: true }, 'data-other-site'],
  ] as const)('a slow request with %o is marked', (over, mark) => {
    expect(slowOf([slow('slow-request', 'warn', over)])).toContain(mark);
  });

  it('a finished slow request on the own site has neither mark (control)', () => {
    expect(slowOf([slow('slow-request', 'warn')])).not.toMatch(/data-pending|data-other-site/);
  });

  it('a load row says the time and the limit it went over, in seconds, and the screen sizes', () => {
    const pages = [375, 768, 1440].map((w) => pass('/a', w, { lcpMs: 100, cls: 0 }));
    const html = slowOf([slow('slow-load', 'fail', { route: '/a', viewports: [375, 768, 1440] })], { pages });
    expect(textOf(html)).toContain(COPY.performance.slowLoad('12.4 s', '10 s'));
    expect(textOf(html)).toContain('Page took 12.4 s to load (over 10 s)');
    expect(textOf(html)).toContain(COPY.widths([375, 768, 1440], [375, 768, 1440]));
  });

  it('a request row says what was asked, how long it took and the limit; a request that never finished says so', () => {
    const done = textOf(slowOf([slow('slow-request', 'warn', { actual: 7000 })]));
    expect(done).toContain(COPY.performance.slowRequest('GET /api/feed', '7 s', '5 s'));
    expect(done).toContain('GET /api/feed took 7 s (over 5 s)');
    const open = textOf(slowOf([slow('slow-request', 'warn', { pending: true, actual: 11_000 })]));
    expect(open).toContain(COPY.performance.slowPending('GET /api/feed', '10 s'));
    expect(open).toContain(COPY.performance.slowNeverFinished);
  });

  it('a row that fails the run says so, and a row of the same band that does not gate does not', () => {
    // the list of rows only: the intro above it says that over 10 s fails the run
    const rowsOfSlow = (findings: Finding[]): string => textOf(/<ul class="slowlist">[\s\S]*<\/ul>/.exec(slowOf(findings))?.[0] ?? '');
    const fails = rowsOfSlow([slow('slow-load', 'fail', { gating: true })]);
    expect(fails).toContain(COPY.performance.slowFails);
    const dev = rowsOfSlow([slow('slow-load', 'fail', { gating: false })]);
    expect(dev).not.toContain(COPY.performance.slowFails);
    expect(dev).toContain(COPY.performance.slowWarning);
  });

  it('a request of another site says that it does not fail the run', () => {
    expect(textOf(slowOf([slow('slow-request', 'warn', { otherSite: true })]))).toContain(COPY.performance.slowOtherSite);
    expect(textOf(slowOf([slow('slow-request', 'warn')]))).not.toContain(COPY.performance.slowOtherSite);
  });

  it('a request to an own API origin is never said to be another site, at 6 s or at 12 s', () => {
    // the check judges `perf.apiOrigins` as the app's own: no "another site" in its message, and a fail at 12 s
    const apiUrl = 'https://api.shop.test/feed';
    const slowApi = slowOf([slow('slow-request', 'warn', { url: apiUrl, actual: 6000 })]);
    expect(slowApi).toContain('data-slow="request"');
    expect(slowApi).not.toContain('data-other-site');
    expect(textOf(slowApi)).not.toContain(COPY.performance.slowOtherSite);
    // the dev-server case: band fail, not gating, an own API origin
    const devFail = slowOf([slow('slow-request', 'fail', { url: apiUrl, gating: false })]);
    expect(devFail).toContain('data-band="fail"');
    expect(devFail).not.toContain('data-other-site');
    expect(textOf(devFail)).not.toContain(COPY.performance.slowOtherSite);
  });

  it('a warn row past 10 s whose message does not name another site is not said to be one (a raised perf.slowFailMs)', () => {
    const html = slowOf([slow('slow-request', 'warn', { actual: 12_400 })]);
    expect(html).toContain('data-slow="request"');
    expect(html).not.toContain('data-other-site');
  });

  it('a request of another site is marked and still has the band the check gave it', () => {
    const html = slowOf([slow('slow-request', 'warn', { otherSite: true })]);
    expect(html).toContain('data-other-site');
    expect(html).toContain('data-band="warn"');
    expect(textOf(html)).toContain('GET /api/feed took 12.4 s');
  });

  it('a run with no slow finding says that no page or request was slow, with no number, and has no row', () => {
    const html = slowOf([advice('large-js')], loaded());
    expect(textOf(html)).toContain(COPY.performance.slowNone(undefined));
    expect(dataValues(html, 'slow')).toEqual([]);
    // an ignored slow finding is no row
    expect(dataValues(slowOf([{ ...slow('slow-load', 'fail'), status: 'suppressed' }]), 'slow')).toEqual([]);
  });

  it('the text of a request is escaped', () => {
    const hostile = { ...slow('slow-request', 'warn'), message: 'GET /<img src=x onerror=alert(1)> took 7.0 s (over 5 s)' };
    const html = slowOf([hostile]);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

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

/** The table of the routes with a measure that is not good (the one with the caption that counts them), or '' when there is none. */
const problemTable = (html: string): string => /<table class="m vtable"><caption>[\s\S]*?<\/table>/.exec(html)?.[0] ?? '';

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
