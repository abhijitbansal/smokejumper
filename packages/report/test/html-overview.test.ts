import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { buildCtx } from '../src/html/context';
import type { NetworkPage, ReportExtras } from '../src/html/extras';
import { flagBox } from '../src/html/parts';
import { bandGeometry, fmtMetric, metricCells, referenceFor, refLabel, routesOf, valueAt, valueCells, worstOf, type Reference } from '../src/html/references';
import { finding, report, tab } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const ctxOf = (r: Report, extras: ReportExtras = {}) => buildCtx(r, extras);
const overviewOf = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'overview');

/** The body of one panel of a tab: what follows its `</h2>` up to the end of its section. */
function panelBody(html: string, slug: string): string {
  const start = html.indexOf(`<section aria-labelledby="h-${slug}">`);
  if (start === -1) throw new Error(`no panel "${slug}"`);
  const end = html.indexOf('</section>', start);
  const section = html.slice(start, end);
  return section.slice(section.indexOf('</h2>') + '</h2>'.length);
}
/** The row of the Page metrics table that starts with a route link. */
function metricsRow(html: string, route: string): string {
  const row = new RegExp(`<tr><th scope="row"><a href="#findings" data-route="${route.replace(/[/\\^$.*+?()[\]{}|]/g, '\\$&')}">[\\s\\S]*?</tr>`).exec(panelBody(html, 'page-metrics'));
  if (row === null) throw new Error(`no metrics row for ${route}`);
  return row[0];
}
const metricsRoutes = (html: string): string[] => [...panelBody(html, 'page-metrics').matchAll(/<tr><th scope="row"><a href="#findings" data-route="([^"]*)">/g)].map((m) => m[1] as string);

function pass(route: string, viewport: number, metrics: PageResult['metrics'], over: Partial<PageResult> = {}): PageResult {
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics, ...over };
}
const vitals = (lcpMs: number | null, cls: number | null = 0): PageResult['metrics'] => ({ lcpMs, cls, inpMs: null, ttfbMs: 5 });
const withPages = (pages: PageResult[], findings: Finding[] = []): Report => report(findings, { pages });
const networkPage = (route: string, viewport: number, over: Partial<NetworkPage> = {}): NetworkPage => ({
  route, viewport, requestLog: `requests/x@${viewport}.json`, requests: 31, transferBytes: 1_153_434, failedCount: 0, failed: [], slowest: [],
  thirdParty: { requests: 0, transferBytes: 0, share: 0 }, ...over,
});
const perfFinding = (over: Partial<Finding>): Finding => finding({ source: 'perf', gating: false, severity: 'low', ...over });
const exitWith = (base: Report, exitCode: 0 | 1 | 2 | 3, over: Partial<Report['summary']> = {}): Report => ({ ...base, summary: { ...base.summary, exitCode, ...over } });

const GATING_FLAG = '<span class="flag flag-c" title="gating"><span aria-hidden="true">C</span><span class="vh">gating</span></span>';

describe('bandGeometry', () => {
  it('places the range and the value on one scale', () => {
    expect(bandGeometry(1400, 2500)).toEqual({ bandPct: 83.3, markPct: 46.7, over: false });
    expect(bandGeometry(2500, 2500)).toEqual({ bandPct: 83.3, markPct: 83.3, over: false });
    expect(bandGeometry(2501, 2500)).toEqual({ bandPct: 83.3, markPct: 83.3, over: true });
    expect(bandGeometry(5000, 2500)).toEqual({ bandPct: 41.7, markPct: 83.3, over: true });
    expect(bandGeometry(0, 0)).toEqual({ bandPct: 0, markPct: 0, over: false });
    expect(bandGeometry(0.2, 0)).toEqual({ bandPct: 0, markPct: 83.3, over: true });
  });
});

describe('the formats of a metric', () => {
  it.each([
    ['lcpMs', 1400, '1.4 s'],
    ['lcpMs', 120, '120 ms'],
    ['cls', 0.0123, '0.012'],
    ['cls', 0.1, '0.1'],
    ['cls', 0, '0'],
    ['cls', 0.05, '0.05'],
    ['transferBytes', 1_153_434, '1.1 MB'],
    ['transferBytes', 412_000, '402 KB'],
    ['requests', 31, '31'],
  ] as const)('fmtMetric %s %s is %s', (metric, value, text) => {
    expect(fmtMetric(metric, value)).toBe(text);
  });

  it.each([
    ['lcpMs', 2500, 'ref 0-2.5 s'],
    ['lcpMs', 1000, 'ref 0-1.0 s'],
    ['cls', 0.1, 'ref 0-0.1'],
    ['transferBytes', 3_145_728, 'ref 0-3.0 MB'],
    ['requests', 40, 'ref 0-40'],
  ] as const)('refLabel of %s %s is %s', (metric, max, text) => {
    expect(refLabel(metric, { max, source: 'budget' })).toBe(text);
  });
});

describe('valueCells and metricCells', () => {
  const cwv: Reference = { max: 2500, source: 'cwv' };

  it('valueCells show a value with an empty flag cell inside the range, and an H flag above it', () => {
    expect(valueCells('lcpMs', 1400, cwv, 'not measured')).toBe('<td class="n">1.4 s</td><td class="f"></td>');
    expect(valueCells('lcpMs', 2500, cwv, 'not measured')).toBe('<td class="n">2.5 s</td><td class="f"></td>');
    expect(valueCells('lcpMs', 2600, cwv, 'not measured')).toBe(`<td class="n">2.6 s</td><td class="f">${flagBox('H', 'above the reference range')}</td>`);
    expect(valueCells('lcpMs', 2600, cwv, 'not measured', 'C')).toBe(`<td class="n">2.6 s</td><td class="f">${flagBox('C', 'over a gating budget')}</td>`);
  });

  it('valueCells flag nothing without a reference, and say what is missing for a null value', () => {
    expect(valueCells('requests', 900, null, 'not recorded')).toBe('<td class="n">900</td><td class="f"></td>');
    expect(valueCells('requests', null, { max: 40, source: 'budget' }, 'not recorded')).toBe('<td class="n muted">not recorded</td><td class="f"></td>');
    expect(valueCells('lcpMs', null, cwv, 'not measured')).toBe('<td class="n muted">not measured</td><td class="f"></td>');
    // a note is kept after the missing text
    expect(valueCells('lcpMs', null, cwv, 'not measured', 'H', '<small>x</small>')).toBe('<td class="n muted">not measured<small>x</small></td><td class="f"></td>');
  });

  it('metricCells put the band cell first: the range and the value on one scale', () => {
    expect(metricCells('lcpMs', 1400, cwv, 'not measured')).toBe('<td class="b"><i style="width:83.3%"></i><b style="left:46.7%"></b></td><td class="n">1.4 s</td><td class="f"></td>');
  });

  it('metricCells mark a value above the range with an h marker and a shorter band', () => {
    expect(metricCells('lcpMs', 5000, cwv, 'not measured')).toBe(
      `<td class="b"><i style="width:41.7%"></i><b class="h" style="left:83.3%"></b></td><td class="n">5.0 s</td><td class="f">${flagBox('H', 'above the reference range')}</td>`,
    );
  });

  it('metricCells draw no band for a metric with no reference or no value', () => {
    expect(metricCells('requests', 31, null, 'not recorded')).toBe('<td class="b"></td><td class="n">31</td><td class="f"></td>');
    expect(metricCells('lcpMs', null, cwv, 'not measured')).toBe('<td class="b"></td><td class="n muted">not measured</td><td class="f"></td>');
  });
});

describe('referenceFor', () => {
  const budgets = { lcpMs: 1000, cls: 0.05, transferKb: 500, requests: 40 };
  const specs: ReportExtras = { specs: [{ route: '/products', budgets }] };

  it.each([
    ['lcpMs', 1000],
    ['cls', 0.05],
    ['transferBytes', 512_000],
    ['requests', 40],
  ] as const)('uses the spec budget first (%s)', (metric, max) => {
    // the finding says a different limit: the spec wins
    const noisy = report([perfFinding({ details: { ruleId: 'budget-requests', threshold: 99 } })]);
    expect(referenceFor(ctxOf(noisy, specs), '/products', metric)).toEqual({ max, source: 'budget' });
  });

  it('reads a budget from its finding when the extras have none', () => {
    const r = report([perfFinding({ details: { ruleId: 'budget-requests', actual: 52, threshold: 40, unit: 'count' } })]);
    expect(referenceFor(ctxOf(r), '/products', 'requests')).toEqual({ max: 40, source: 'budget' });
    expect(referenceFor(ctxOf(r), '/other', 'requests')).toBeNull();
    const suppressed = report([perfFinding({ status: 'suppressed', details: { ruleId: 'budget-requests', threshold: 40 } })]);
    expect(referenceFor(ctxOf(suppressed), '/products', 'requests')).toEqual({ max: 40, source: 'budget' });
  });

  it.each([
    ['budget-lcp', 'lcpMs', 1800],
    ['budget-cls', 'cls', 0.07],
    ['budget-transfer', 'transferBytes', 614_400],
  ] as const)('reads %s as the %s budget of its route', (ruleId, metric, threshold) => {
    const r = report([perfFinding({ details: { ruleId, threshold } })]);
    expect(referenceFor(ctxOf(r), '/products', metric)).toEqual({ max: threshold, source: 'budget' });
  });

  it('ignores a threshold that is not a finite number, and a finding of another rule', () => {
    expect(referenceFor(ctxOf(report([perfFinding({ details: { ruleId: 'budget-requests', threshold: 'x' } })])), '/products', 'requests')).toBeNull();
    expect(referenceFor(ctxOf(report([perfFinding({ details: { ruleId: 'budget-requests', threshold: Number.NaN } })])), '/products', 'requests')).toBeNull();
    expect(referenceFor(ctxOf(report([perfFinding({ details: { ruleId: 'budget-lcp', threshold: 1800 } })])), '/products', 'requests')).toBeNull();
    // a finding of another check that carries the rule id is not a perf budget
    expect(referenceFor(ctxOf(report([finding({ details: { ruleId: 'budget-requests', threshold: 40 } })])), '/products', 'requests')).toBeNull();
  });

  it('falls back to the good limits for LCP and CLS only', () => {
    const ctx = ctxOf(report());
    expect(referenceFor(ctx, '/products', 'lcpMs')).toEqual({ max: 2500, source: 'cwv' });
    expect(referenceFor(ctx, '/products', 'cls')).toEqual({ max: 0.1, source: 'cwv' });
    expect(referenceFor(ctx, '/products', 'transferBytes')).toBeNull();
    expect(referenceFor(ctx, '/products', 'requests')).toBeNull();
  });

  it('takes the page weight limit from the config, else from a heavy-page finding', () => {
    expect(referenceFor(ctxOf(report(), { perf: { heavyPageKb: 3072, gateBudgets: false } }), '/products', 'transferBytes')).toEqual({ max: 3_145_728, source: 'config' });
    const heavy = report([perfFinding({ route: '/elsewhere', details: { ruleId: 'heavy-page', threshold: 2_097_152 } })]);
    expect(referenceFor(ctxOf(heavy), '/products', 'transferBytes')).toEqual({ max: 2_097_152, source: 'config' });
    // the config beats a finding, and a route budget beats both
    expect(referenceFor(ctxOf(heavy, { perf: { heavyPageKb: 3072, gateBudgets: false } }), '/products', 'transferBytes')).toEqual({ max: 3_145_728, source: 'config' });
    expect(referenceFor(ctxOf(heavy, { ...specs, perf: { heavyPageKb: 3072, gateBudgets: false } }), '/products', 'transferBytes')).toEqual({ max: 512_000, source: 'budget' });
  });

  it('takes the budget of the route it names, not of another', () => {
    expect(referenceFor(ctxOf(report(), specs), '/other', 'lcpMs')).toEqual({ max: 2500, source: 'cwv' });
  });
});

describe('valueAt, worstOf and routesOf', () => {
  it('valueAt reads LCP and CLS from the page metrics and never a missing or non-number key', () => {
    const r = withPages([pass('/a', 375, { lcpMs: 900, cls: null, ttfbMs: 5, weird: 'x' as unknown as number })]);
    const ctx = ctxOf(r);
    expect(valueAt(ctx, '/a', 375, 'lcpMs')).toBe(900);
    expect(valueAt(ctx, '/a', 375, 'cls')).toBeNull();
    expect(valueAt(ctx, '/a', 768, 'lcpMs')).toBeNull();
    expect(valueAt(ctx, '/b', 375, 'lcpMs')).toBeNull();
    const absent = ctxOf(withPages([pass('/a', 375, {})]));
    expect(valueAt(absent, '/a', 375, 'lcpMs')).toBeNull();
    const text = ctxOf(withPages([pass('/a', 375, { lcpMs: 'fast' as unknown as number })]));
    expect(valueAt(text, '/a', 375, 'lcpMs')).toBeNull();
  });

  it('valueAt reads the transfer and the request count from the network summary of that route and width', () => {
    const r = withPages([pass('/a', 375, vitals(100)), pass('/a', 1440, vitals(100))]);
    const ctx = ctxOf(r, { network: { pages: [networkPage('/a', 375, { requests: 31, transferBytes: 1000 }), networkPage('/a', 1440, { transferBytes: null })], notAnalyzed: [] } });
    expect(valueAt(ctx, '/a', 375, 'transferBytes')).toBe(1000);
    expect(valueAt(ctx, '/a', 375, 'requests')).toBe(31);
    expect(valueAt(ctx, '/a', 1440, 'transferBytes')).toBeNull();
    expect(valueAt(ctx, '/a', 768, 'requests')).toBeNull();
    expect(valueAt(ctxOf(r), '/a', 375, 'requests')).toBeNull();
  });

  it('worstOf takes the largest value over the widths and skips a null', () => {
    const r = withPages([pass('/a', 375, vitals(900)), pass('/a', 768, vitals(null)), pass('/a', 1440, vitals(1300))]);
    expect(worstOf(ctxOf(r), '/a', 'lcpMs')).toBe(1300);
    expect(worstOf(ctxOf(withPages([pass('/a', 375, vitals(null)), pass('/a', 768, vitals(null))])), '/a', 'lcpMs')).toBeNull();
    expect(worstOf(ctxOf(r), '/missing', 'lcpMs')).toBeNull();
  });

  it('worstOf does not read a flows pass', () => {
    const r = withPages([pass('/a', 375, vitals(900)), pass('/a', 1440, vitals(5000), { kind: 'flows' })]);
    expect(worstOf(ctxOf(r), '/a', 'lcpMs')).toBe(900);
    expect(worstOf(ctxOf(withPages([pass('/a', 1440, vitals(5000), { kind: 'flows' })])), '/a', 'lcpMs')).toBeNull();
  });

  it('routesOf lists each route once, in report order', () => {
    const r = withPages([pass('/b', 375, {}), pass('/a', 375, {}), pass('/b', 1440, {})]);
    expect(routesOf(ctxOf(r))).toEqual(['/b', '/a']);
    expect(routesOf(ctxOf(withPages([])))).toEqual([]);
  });
});

describe('the gating results panel', () => {
  it('has one row per gating group, with its evidence, and none for a baseline finding', () => {
    const html = overviewOf(report([finding(), finding({ id: 'base000000002', fingerprint: 'b'.repeat(64), message: 'baseline message two', gating: false, status: 'baseline' })]));
    const body = panelBody(html, 'gating-results');
    expect(body).toContain('<table class="g">');
    expect(body).toContain('<th scope="col">Flag</th><th scope="col">Route / width</th><th scope="col">Check and result</th>');
    expect(body).toContain(
      `<tr><td>${GATING_FLAG}</td><th scope="row"><a href="#finding-abc123def456"><code>/products</code></a><small>375 px</small></th><td><span class="fig">overflow</span><small>Text is clipped horizontally</small><small><a href="screenshots/abc123def456@375.png">screenshot</a> · <a href="traces/products@375.zip">trace</a> · <a href="requests/products@375.json">requests</a> · <code>smokejumper/specs/products.md:2</code></small></td></tr>`,
    );
    expect(body.match(/<tr><td>/g)).toHaveLength(1);
    expect(body).not.toContain('baseline message two');
    expect(body).not.toContain('show-trace');
  });

  it('names the count in the heading note, in the singular for one', () => {
    expect(overviewOf(report())).toContain('<h2 id="h-gating-results">Gating results <span>1 critical · 1 page pass</span></h2>');
    const four = report([finding(), finding({ id: 'b0', groupKey: 'k0', route: '/b' })], { summary: { ...report().summary, pages: 4, gating: 2 } });
    expect(overviewOf(four)).toContain('<h2 id="h-gating-results">Gating results <span>2 critical · 4 page passes</span></h2>');
  });

  it('adds the rule id to the check, when the finding has a string one', () => {
    const body = panelBody(overviewOf(report([finding({ source: 'a11y', details: { ruleId: 'image-alt' } })])), 'gating-results');
    expect(body).toContain('<td><span class="fig">a11y image-alt</span><small>');
    expect(panelBody(overviewOf(report([finding({ source: 'a11y', details: { ruleId: 7 } })])), 'gating-results')).toContain('<td><span class="fig">a11y</span><small>');
  });

  it('a group on three widths says so, a group on two routes says so', () => {
    const widths = panelBody(overviewOf(report([finding({ viewports: [375, 768, 1440] })])), 'gating-results');
    expect(widths).toContain('<small>375, 768, 1440 px</small>');
    expect(widths).toContain('<small>Text is clipped horizontally · 3 widths, 1 fix</small>');
    const routes = panelBody(overviewOf(report([finding({ groupKey: 'g'.repeat(64) }), finding({ id: 'x2', route: '/other', groupKey: 'g'.repeat(64) })])), 'gating-results');
    expect(routes).toContain('<small>Text is clipped horizontally · seen on 2 routes, 1 fix</small>');
    expect(routes.match(/<tr><td>/g)).toHaveLength(1);
    // control: one route at one width has no such suffix
    expect(panelBody(overviewOf(report()), 'gating-results')).toContain('<small>Text is clipped horizontally</small>');
  });

  it.each([
    ['no finding at all', report([])],
    ['one baseline finding', report([finding({ gating: false, status: 'baseline' })])],
  ])('a PASS run says there are no gating results (%s)', (_label, r) => {
    expect(panelBody(overviewOf(r), 'gating-results')).toBe('<p>No gating results.</p>');
  });

  it('an incomplete run names its causes', () => {
    const base = report([]);
    const one = exitWith(base, 3, { flows: { ...base.summary.flows, skipped: 1, needModel: 1 } });
    expect(panelBody(overviewOf(one), 'gating-results')).toBe('<p>No gating results, but 1 flow needs a model or a cached action.</p>');
    const three = { ...exitWith(base, 3, { budgetExhausted: true, flows: { ...base.summary.flows, needModel: 2 } }), pages: [{ ...base.pages[0]!, incomplete: ['console'] }] };
    expect(panelBody(overviewOf(three), 'gating-results')).toBe(
      '<p>No gating results, but the budget ran out before the run completed, 1 page pass had a check that did not complete and 2 flows need a model or a cached action.</p>',
    );
  });

  it('a crashed run names the crash before any gating row, escaped', () => {
    const base = report([finding({ message: 'gating row text' })]);
    const crashed = { ...exitWith(base, 2), warnings: ['run stopped early: browser <b>closed</b>'] };
    const body = panelBody(overviewOf(crashed), 'gating-results');
    expect(body.startsWith('<p>The run stopped early after an error: browser &lt;b&gt;closed&lt;/b&gt;.</p>')).toBe(true);
    expect(body.indexOf('The run stopped early')).toBeLessThan(body.indexOf('gating row text'));
    expect(body).not.toContain('<b>closed');
    // without a crash warning the page points at the warnings, and with no gating group it still says there are no results
    expect(panelBody(overviewOf(exitWith(report([]), 2)), 'gating-results')).toBe('<p>The run stopped early after an error: see the warnings.</p><p>No gating results.</p>');
  });

  it('escapes the route, the message and the check of a row', () => {
    const body = panelBody(overviewOf(report([finding({ route: '/<b>bold</b>', message: '<img src=x onerror=alert(1)>', source: 'a<i>' as Finding['source'] })])), 'gating-results');
    expect(body).not.toContain('<b>bold');
    expect(body).not.toContain('<img');
    expect(body).not.toContain('<i>');
    expect(body).toContain('&lt;b&gt;bold&lt;/b&gt;');
  });
});

describe('the borderline line', () => {
  const advisory = (route: string, message: string, over: Partial<Finding> = {}): Finding => perfFinding({ id: `adv-${route}`, route, message, ...over });
  const line = (html: string): string => /<p class="adv">[\s\S]*?<\/p>/.exec(html)?.[0] ?? '';
  const BOX = flagBox('B', 'advisory');

  it('counts advisory groups, names the first and links to them', () => {
    const r = report([finding(), advisory('/a', 'Large JavaScript chunk'), advisory('/b', 'Another advice')], { summary: { ...report().summary, suppressed: 2 } });
    expect(line(overviewOf(r))).toBe(
      `<p class="adv">${BOX}<span><b>2 borderline</b> results are advisory and do not fail the run. 2 suppressed. Largest: <code>/a</code>: Large JavaScript chunk.</span> <a href="#findings" data-gate="advisory">Show them</a></p>`,
    );
  });

  it('counts a group of several findings once', () => {
    const r = report([advisory('/a', 'one', { groupKey: 'k'.repeat(64) }), advisory('/b', 'two', { groupKey: 'k'.repeat(64) })]);
    expect(line(overviewOf(r))).toContain('<b>1 borderline</b> result is advisory and does not fail the run. Largest: <code>/a</code>: one.</span>');
  });

  it('leaves the suppressed count out at 0, and the line out without an advisory group', () => {
    const r = report([advisory('/a', 'one')]);
    expect(line(overviewOf(r))).not.toContain('suppressed');
    expect(overviewOf(report())).not.toContain('class="adv"');
    // a suppressed group is not borderline: the summary says how many, the line is not drawn for them alone
    const onlySuppressed = report([advisory('/a', 'one', { status: 'suppressed' })], { summary: { ...report().summary, suppressed: 1 } });
    expect(overviewOf(onlySuppressed)).not.toContain('class="adv"');
  });

  it('cuts the largest message at 140 characters', () => {
    const exact = line(overviewOf(report([advisory('/a', 'x'.repeat(140))])));
    expect(exact).toContain(`<code>/a</code>: ${'x'.repeat(140)}.</span>`);
    const over = line(overviewOf(report([advisory('/a', 'x'.repeat(141))])));
    expect(over).toContain(`<code>/a</code>: ${'x'.repeat(139)}….</span>`);
    expect(over).not.toContain('x'.repeat(140));
  });

  it('names the value as the metrics table does, ahead of the message, which stays verbatim', () => {
    const heavy = advisory('/perf/heavy-page', 'The page transfers 3774.0 KB in 41 requests (over 3072 KB)', { details: { ruleId: 'heavy-page', actual: 3_864_576, threshold: 3_145_728, unit: 'bytes' } });
    expect(line(overviewOf(report([heavy])))).toContain('Largest: <code>/perf/heavy-page</code>: <span class="fig">3.7 MB</span> · The page transfers 3774.0 KB in 41 requests (over 3072 KB).</span>');
    // a time reads as the table's LCP does
    const slow = advisory('/b', 'Slow API', { details: { ruleId: 'slow-api', actual: 1400, threshold: 1000, unit: 'ms' } });
    expect(line(overviewOf(report([slow])))).toContain('<code>/b</code>: <span class="fig">1.4 s</span> · Slow API.</span>');
  });

  it('leaves the value out when the finding has no usable actual', () => {
    const noActual = advisory('/a', 'one', { details: { ruleId: 'large-js', unit: 'bytes' } });
    expect(line(overviewOf(report([noActual])))).toContain('<code>/a</code>: one.</span>');
    const notANumber = advisory('/a', 'one', { details: { ruleId: 'large-js', actual: 'big', unit: 'bytes' } });
    expect(line(overviewOf(report([notANumber])))).toContain('<code>/a</code>: one.</span>');
    const noUnit = advisory('/a', 'one', { details: { ruleId: 'large-js', actual: 12 } });
    expect(line(overviewOf(report([noUnit])))).toContain('<code>/a</code>: one.</span>');
  });

  it('escapes the route and the message', () => {
    const html = line(overviewOf(report([advisory('/<b>r</b>', '<img src=x onerror=alert(1)>')])));
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>r');
  });
});

describe('the legend', () => {
  // each entry is one nowrap unit, so a narrow screen never leaves a letter alone at the end of a line
  const LEGEND =
    '<p class="legend"><span><i class="sw"></i> reference range</span> · <span><b class="mk"></b> value</span> · <span><b>H</b> above range</span> · <span><b>C</b> gating</span> · <span><b>B</b> advisory</span></p>';

  it.each([
    ['a failing run', report()],
    ['a green run', report([])],
  ])('is on the page of %s, and holds no flag element', (_label, r) => {
    const html = overviewOf(r);
    expect(html).toContain(LEGEND);
    expect(LEGEND).not.toContain('flag');
  });
});

describe('the page metrics panel', () => {
  it('flags a value above its range and leaves one inside it alone', () => {
    const over = metricsRow(overviewOf(withPages([pass('/a', 375, vitals(2501))])), '/a');
    expect(over).toContain('class="flag flag-h"');
    expect(over).toContain('<b class="h"');
    const inside = metricsRow(overviewOf(withPages([pass('/a', 375, vitals(2500))])), '/a');
    expect(inside).not.toContain('flag-h');
    expect(inside).not.toContain('<b class="h"');
    expect(inside).toContain('<td class="n">2.5 s</td>');
  });

  it('shows the worst width of a route, and flags a weight over the configured limit', () => {
    const r = withPages([pass('/a', 375, vitals(1000)), pass('/a', 1440, vitals(1500))]);
    const extras: ReportExtras = {
      network: { pages: [networkPage('/a', 375, { transferBytes: 1_000_000 }), networkPage('/a', 1440, { transferBytes: 4_000_000 })], notAnalyzed: [] },
      perf: { heavyPageKb: 3072, gateBudgets: false },
    };
    const row = metricsRow(overviewOf(r, extras), '/a');
    expect(row).toContain('<td class="n">1.5 s</td>');
    expect(row).toContain(`<td class="n">3.8 MB</td><td class="f">${flagBox('H', 'above the reference range')}</td>`);
  });

  it('a route with no network summary says its transfer was not recorded, never 0', () => {
    const html = overviewOf(report());
    expect(html).toContain('<td class="b"></td><td class="n muted">not recorded</td><td class="f"></td>');
    expect(html).not.toContain('0 KB');
    // control: the LCP of the same row is shown
    expect(html).toContain('<td class="n">120 ms</td>');
  });

  it('a metric with no source has a value and no band', () => {
    const extras: ReportExtras = { network: { pages: [networkPage('/products', 375, { requests: 31, transferBytes: null })], notAnalyzed: [] } };
    const row = metricsRow(overviewOf(report(), extras), '/products');
    expect(row).toContain('<td class="b"></td><td class="n">31</td><td class="f"></td>');
    // a null size is not recorded either
    expect(row).toContain('<td class="b"></td><td class="n muted">not recorded</td><td class="f"></td>');
  });

  it('a null LCP reads not measured', () => {
    const row = metricsRow(overviewOf(withPages([pass('/a', 375, vitals(null))])), '/a');
    expect(row).toContain('<td class="b"></td><td class="n muted">not measured</td>');
    expect(row).not.toContain('>0 ms<');
  });

  describe('the reference in the heading', () => {
    const two = (budget?: number): { r: Report; extras: ReportExtras } => ({
      r: withPages([pass('/a', 375, vitals(900)), pass('/b', 375, vitals(900))]),
      extras: budget === undefined ? {} : { specs: [{ route: '/a', budgets: { lcpMs: budget } }] },
    });

    it('carries the range that every row shares, and where it comes from', () => {
      const { r, extras } = two();
      const html = overviewOf(r, extras);
      // successor of `LCP (ref 0-2.5 s)`: the source moved from the rows into the heading
      expect(html).toContain('<th scope="col" colspan="3">LCP (ref 0-2.5 s, cwv)</th>');
      expect(panelBody(html, 'page-metrics')).not.toContain('<small>ref');
      const both = overviewOf(r, { specs: [{ route: '/a', budgets: { lcpMs: 1000 } }, { route: '/b', budgets: { lcpMs: 1000 } }] });
      expect(both).toContain('<th scope="col" colspan="3">LCP (ref 0-1.0 s, budget)</th>');
      expect(panelBody(both, 'page-metrics')).not.toContain('<small>ref');
    });

    it('puts the most common range in the heading and a note only on the rows that differ', () => {
      const r = withPages([pass('/a', 375, vitals(900)), pass('/b', 375, vitals(900)), pass('/c', 375, vitals(900))]);
      const html = overviewOf(r, { specs: [{ route: '/b', budgets: { lcpMs: 1000 } }] });
      expect(html).toContain('<th scope="col" colspan="3">LCP (ref 0-2.5 s, cwv)</th>');
      expect(metricsRow(html, '/b')).toContain('<td class="n">900 ms<small>ref 0-1.0 s (budget)</small></td>');
      // control: the rows on the heading's range carry no note
      expect(metricsRow(html, '/a')).toContain('<td class="n">900 ms</td>');
      expect(metricsRow(html, '/c')).toContain('<td class="n">900 ms</td>');
      expect(panelBody(html, 'page-metrics').match(/<small>ref/g)).toHaveLength(1);
    });

    it('breaks a tie by the first row in the listed order', () => {
      // successor of `leaves the heading plain when the rows differ`: one row cannot outvote the other, so the first one names the heading
      const { r, extras } = two(1000);
      const html = overviewOf(r, extras);
      expect(html).toContain('<th scope="col" colspan="3">LCP (ref 0-1.0 s, budget)</th>');
      expect(metricsRow(html, '/a')).toContain('<td class="n">900 ms</td>');
      expect(metricsRow(html, '/b')).toContain('<td class="n">900 ms<small>ref 0-2.5 s (cwv)</small></td>');
    });

    it('has a plain heading for a metric no row has a source for', () => {
      const html = overviewOf(report());
      expect(html).toContain('<th scope="col" colspan="3">Requests</th>');
    });

    it('says "no range" on a row with a value and no range under a heading that has one', () => {
      const r = withPages([pass('/a', 375, vitals(900)), pass('/b', 375, vitals(900)), pass('/c', 375, vitals(900))]);
      const html = overviewOf(r, { specs: [{ route: '/a', budgets: { requests: 40 } }, { route: '/b', budgets: { requests: 40 } }], network: { pages: [networkPage('/a', 375), networkPage('/b', 375), networkPage('/c', 375, { requests: 60 })], notAnalyzed: [] } });
      expect(html).toContain('<th scope="col" colspan="3">Requests (ref 0-40, budget)</th>');
      expect(metricsRow(html, '/c')).toContain('<td class="n">60<small>no range</small></td>');
      // control: the rows on the heading's range carry no note
      expect(metricsRow(html, '/a')).toContain('<td class="n">31</td>');
      expect(metricsRow(html, '/b')).toContain('<td class="n">31</td>');
      // control: a row with no value says what is missing, not "no range"
      const missing = overviewOf(r, { specs: [{ route: '/a', budgets: { requests: 40 } }, { route: '/b', budgets: { requests: 40 } }], network: { pages: [networkPage('/a', 375), networkPage('/b', 375)], notAnalyzed: [] } });
      expect(metricsRow(missing, '/c')).not.toContain('no range');
    });

    it('keeps a row\'s own range after "not measured" when it differs from the heading', () => {
      const r = withPages([pass('/a', 375, vitals(900)), pass('/b', 375, vitals(900)), pass('/c', 375, vitals(null))]);
      const html = overviewOf(r, { specs: [{ route: '/c', budgets: { lcpMs: 1000 } }] });
      expect(html).toContain('<th scope="col" colspan="3">LCP (ref 0-2.5 s, cwv)</th>');
      expect(metricsRow(html, '/c')).toContain('<td class="n muted">not measured<small>ref 0-1.0 s (budget)</small></td>');
    });

    it('keeps a plain heading when most rows have no range, and the one row with a range names it', () => {
      const r = withPages([pass('/a', 375, vitals(900)), pass('/b', 375, vitals(900)), pass('/c', 375, vitals(900))]);
      const html = overviewOf(r, { specs: [{ route: '/a', budgets: { requests: 40 } }], network: { pages: ['/a', '/b', '/c'].map((route) => networkPage(route, 375)), notAnalyzed: [] } });
      expect(html).toContain('<th scope="col" colspan="3">Requests</th>');
      expect(metricsRow(html, '/a')).toContain('<td class="n">31<small>ref 0-40 (budget)</small></td>');
      // control: a row with no range keeps its value and has no note
      expect(metricsRow(html, '/b')).toContain('<td class="b"></td><td class="n">31</td><td class="f"></td>');
    });
  });

  it('lists 12 routes, flagged ones first, and counts the rest', () => {
    const pages = Array.from({ length: 15 }, (_, i) => pass(`/r${i}`, 375, vitals(i === 14 ? 3000 : 1000)));
    const html = overviewOf(withPages(pages));
    const listed = metricsRoutes(html);
    expect(listed).toHaveLength(12);
    expect(listed[0]).toBe('/r14');
    expect(listed.slice(1)).toEqual(Array.from({ length: 11 }, (_, i) => `/r${i}`));
    expect(panelBody(html, 'page-metrics')).toContain('<p class="muted">and 3 more routes in <a href="#routes">Routes</a>.</p>');
    expect(html).toContain('<h2 id="h-page-metrics">Page metrics <span>15 routes, worst of 1 width</span></h2>');
    // control: 12 routes need no such line
    const twelve = overviewOf(withPages(pages.slice(0, 12)));
    expect(metricsRoutes(twelve)).toHaveLength(12);
    expect(twelve).not.toContain('more route');
    // control: 13 routes say "1 more route"
    expect(panelBody(overviewOf(withPages(pages.slice(0, 13))), 'page-metrics')).toContain('and 1 more route in <a href="#routes">Routes</a>.');
  });

  it('puts the route with more flags before one with fewer, then keeps report order', () => {
    const pages = [pass('/plain', 375, vitals(100)), pass('/one', 375, vitals(3000)), pass('/two', 375, vitals(3000)), pass('/also-plain', 375, vitals(100))];
    const extras: ReportExtras = { network: { pages: [networkPage('/two', 375, { transferBytes: 9_000_000 })], notAnalyzed: [] }, perf: { heavyPageKb: 3072, gateBudgets: false } };
    expect(metricsRoutes(overviewOf(withPages(pages), extras))).toEqual(['/two', '/one', '/plain', '/also-plain']);
  });

  it('links a route to the findings of that route, escaped', () => {
    const html = overviewOf(withPages([pass('/a"b<i>', 375, vitals(100))]));
    expect(html).toContain('<th scope="row"><a href="#findings" data-route="/a&quot;b&lt;i&gt;"><code>/a&quot;b&lt;i&gt;</code></a></th>');
    expect(html).not.toContain('<i>');
  });

  it('says so when the run has no page pass', () => {
    const html = overviewOf(withPages([]));
    expect(panelBody(html, 'page-metrics')).toBe('<p>No page passes in this run.</p>');
  });
});

describe('the layout and the run totals', () => {
  it('holds the gating results and the metrics in two columns', () => {
    const html = overviewOf(report());
    expect(html).toContain('<div class="cols"><div><section aria-labelledby="h-gating-results">');
    expect(html).toContain('</div><div><section aria-labelledby="h-page-metrics">');
    expect(html.indexOf('h-gating-results')).toBeLessThan(html.indexOf('class="legend"'));
    expect(html.indexOf('class="legend"')).toBeLessThan(html.indexOf('h-page-metrics'));
    expect(html.indexOf('h-page-metrics')).toBeLessThan(html.indexOf('h-run-totals'));
  });

  it('the run totals keep the old summary texts', () => {
    const base = report([finding()]);
    const r = exitWith(base, 1, {
      modelCalls: 3, costUsd: 0.1 + 0.2, flows: { passed: 1, healed: 0, failed: 2, skipped: 0 }, judgments: { pass: 0, fail: 3, unsure: 0, skipped: 0 },
      findings: 7, gating: 5, new: 5, baseline: 1, suppressed: 1, pages: 3,
    });
    const body = panelBody(overviewOf(r), 'run-totals');
    expect(body).toContain('<p class="by-check">By check: <span class="fig">overflow 1</span></p>');
    expect(body).toContain('<dt>Mode</dt><dd>crawl</dd>');
    expect(body).toContain('<dt>Pages</dt><dd>3</dd>');
    expect(body).toContain('<dt>Findings</dt><dd>7 (5 gating, 5 new, 1 baseline, 1 suppressed)</dd>');
    expect(body).toContain('<dt>Flows</dt><dd>1 passed, 0 healed, 2 failed, 0 skipped</dd>');
    expect(body).toContain('<dt>Model</dt><dd>3 calls, $0.3000</dd>');
    expect(body).not.toContain('0.30000000000000004');
    expect(body).toContain('<dt>Judgments</dt><dd>0 pass, 3 fail, 0 unsure, 0 skipped (advisory)</dd>');
    expect(body).toContain('<dl class="totals">');
    // the header holds these, so the totals do not repeat them
    for (const label of ['Base URL', 'Started', 'Duration', 'Exit code']) expect(body).not.toContain(`<dt>${label}</dt>`);
  });

  it('counts the findings by check, largest count first, then by name, and never a suppressed one', () => {
    const at = (i: number, source: Finding['source'], over: Partial<Finding> = {}): Finding => finding({ id: `c${i}`, groupKey: `k${i}`, source, ...over });
    const r = report([at(0, 'perf'), at(1, 'console'), at(2, 'console'), at(3, 'a11y'), at(4, 'overflow', { status: 'suppressed', gating: false })]);
    expect(panelBody(overviewOf(r), 'run-totals')).toContain('<p class="by-check">By check: <span class="fig">console 2 · a11y 1 · perf 1</span></p>');
    expect(panelBody(overviewOf(report([])), 'run-totals')).toContain('<p class="by-check">No findings.</p>');
  });

  it('keeps Warnings, New routes and Impact when the report has them, and omits them otherwise', () => {
    const base = report([], { warnings: ['network did not go idle'], newRoutes: ['/pricing'] });
    const html = overviewOf({ ...base, impact: { affected: ['checkout'], reason: { checkout: ['src/a.ts'] }, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: [], warnings: [] } });
    expect(html).toContain('<h2 id="h-warnings">Warnings</h2><ul><li>network did not go idle</li></ul>');
    expect(html).toContain('<h2 id="h-new-routes">New routes</h2><ul><li><code>/pricing</code></li></ul>');
    expect(html).toContain('>Impact</h2>');
    const none = overviewOf(report([]));
    for (const title of ['Warnings', 'New routes', 'Impact']) expect(none).not.toContain(`>${title}</h2>`);
  });
});

describe('a green run with advisory findings', () => {
  it('has no gating flag and no failing verdict', () => {
    const advisory = Array.from({ length: 3 }, (_, i) => perfFinding({ id: `a${i}`, groupKey: `k${i}`, route: `/r${i}`, details: { ruleId: 'large-js' } }));
    const green = renderHtml(report(advisory));
    // the stylesheet names both selectors on every page, so the oracle is the attribute
    expect(green).not.toContain('class="flag flag-c"');
    expect(green).not.toContain('class="verdict verdict-fail"');
    expect(green).toContain('class="verdict verdict-pass"');
    // control: a page that gates has both
    const red = renderHtml(report());
    expect(red).toContain('class="flag flag-c"');
    expect(red).toContain('class="verdict verdict-fail"');
  });
});

describe('the Overview of a 300-route crawl', () => {
  it('stays within its share', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'overview')).toBeLessThan(TAB_BUDGET_KB.overview);
    // control: every gating row is there
    expect(tab(html, 'overview').match(/class="flag flag-c"/g)).toHaveLength(100);
    expect(metricsRoutes(tab(html, 'overview'))).toHaveLength(12);
    expect(tab(html, 'overview')).toContain('and 288 more routes in <a href="#routes">Routes</a>.');
  });
});
