
import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { COPY, whatToDo } from '../src/html/copy';
import { buildCtx } from '../src/html/context';
import type { NetworkPage, ReportExtras, RouteSpecFacts } from '../src/html/extras';
import { flagBox } from '../src/html/parts';
import { bandGeometry, fmtMetric, metricCells, referenceFor, refLabel, routesOf, valueAt, valueCells, worstOf, type Reference } from '../src/html/references';
import { aiStatus, fixList, healthBlock, kindTable, limitsBlock, OVERVIEW_ROUTES, runDetails, secretCallout } from '../src/html/tab-overview';
import { runSetup } from '../src/html/run-setup';
import { THEME } from '../src/html/theme';
import { dataValues, finding, PERF, report, tab, textOf } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const ctxOf = (r: Report, extras: ReportExtras = {}) => buildCtx(r, extras);
/** The Run setup fold without its printed copy, so a row is counted once. */
const foldOf = (ctx: ReturnType<typeof ctxOf>): string => runSetup(ctx).split('<div class="rs-print"')[0]!;
const overviewOf = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'overview');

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
    expect(referenceFor(ctxOf(report(), { perf: PERF }), '/products', 'transferBytes')).toEqual({ max: 3_145_728, source: 'config' });
    const heavy = report([perfFinding({ route: '/elsewhere', details: { ruleId: 'heavy-page', threshold: 2_097_152 } })]);
    expect(referenceFor(ctxOf(heavy), '/products', 'transferBytes')).toEqual({ max: 2_097_152, source: 'config' });
    // the config beats a finding, and a route budget beats both
    expect(referenceFor(ctxOf(heavy, { perf: PERF }), '/products', 'transferBytes')).toEqual({ max: 3_145_728, source: 'config' });
    expect(referenceFor(ctxOf(heavy, { ...specs, perf: PERF }), '/products', 'transferBytes')).toEqual({ max: 512_000, source: 'budget' });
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

// ---- the Overview of 0.3: one block per question, in a fixed order (Task 10) ----
// The 0.2 panels (gating results, borderline line, legend, page metrics, run totals) and their tests are superseded by D320.

const baseRun = report().run;
const T = '2026-12-03T12:00:00.000Z';
const summaryOf = (): Report['summary'] => report([]).summary;
const times = <V,>(n: number, make: (i: number) => V): V[] => Array.from({ length: n }, (_, i) => make(i));
const mustFix = (over: Partial<Finding> = {}): Finding => finding({ gating: true, ...over });
const slow = (ruleId: 'slow-load' | 'slow-request', band: 'warn' | 'fail', over: Partial<Finding> = {}): Finding =>
  finding({
    id: `slow-${ruleId}-${band}`, source: 'perf', gating: band === 'fail', severity: band === 'fail' ? 'high' : 'medium', message: 'a slow thing',
    details: { ruleId, band, actual: band === 'fail' ? 12_400 : 6_200, threshold: band === 'fail' ? 10_000 : 5_000, unit: 'ms' }, ...over,
  });
const secretFinding = (over: Partial<Finding> = {}): Finding =>
  finding({ id: 'secret1', source: 'security', gating: false, severity: 'critical', route: '/security', details: { ruleId: 'secret-in-page' }, ...over });
const pageFinding = (kind: string | undefined, over: Partial<Finding> = {}): Finding =>
  finding({ source: 'page', gating: true, ...(kind === undefined ? {} : { details: { kind } }), ...over });
/** One page pass per load time, each on a route of its own. */
const loaded = (loadTimes: number[]): PageResult[] => loadTimes.map((loadMs, i) => pass(`/p${i}`, 375, { lcpMs: 100, loadMs }));
const partsOf = (html: string): string[] => dataValues(html, 'part');
/** What follows `data-part="<name>"` up to the next `data-part` of the same page, so one part can be read alone. */
const partOf = (html: string, name: string): string => {
  const start = html.indexOf(`data-part="${name}"`);
  if (start === -1) throw new Error(`no part "${name}"`);
  return html.slice(start);
};

describe('the order of the Overview', () => {
  const referenceLike = (): Report =>
    report([mustFix(), secretFinding()], {
      run: { ...baseRun, crawl: { maxPages: 50, moreFound: 12 } },
      review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [] },
    });

  it('the parts come in the fixed order', () => {
    const order = partsOf(overviewOf(referenceLike())).filter((p) => ['health', 'fix-list', 'by-kind', 'secret-callout', 'limits', 'ai-status', 'run-details'].includes(p));
    expect(order).toEqual(['health', 'fix-list', 'by-kind', 'secret-callout', 'limits', 'ai-status', 'run-details']);
  });

  // Task 15 (D364): on a green run the suggestions can fill the page, and a leaked secret must still be on the first screen, so the callout
  // comes straight after the health block there; on a failing run it keeps its place after the kinds
  it('on a green run the secret callout follows the health block and comes before the suggestions', () => {
    const green = report([secretFinding(), finding({ gating: false, severity: 'medium', route: '/other' })]);
    expect(dataValues(overviewOf(green), 'verdict')).toEqual(['pass']); // control: the run is green
    const order = partsOf(overviewOf(green)).filter((p) => ['health', 'fix-list', 'by-kind', 'secret-callout'].includes(p));
    expect(order).toEqual(['health', 'secret-callout', 'fix-list', 'by-kind']);
  });

  it('a run with nothing to report still has the health block, the all-clear and the run details, and none of the optional parts (control)', () => {
    const present = partsOf(overviewOf(report([])));
    expect(present).toEqual(expect.arrayContaining(['health', 'all-clear', 'ai-status', 'run-details']));
    for (const optional of ['fix-list', 'by-kind', 'by-route', 'secret-callout', 'limits']) expect(present, optional).not.toContain(optional);
  });
});

describe('the verdict', () => {
  it.each([
    [report([mustFix()]), 'fail'],
    [report([finding({ gating: false, severity: 'low' })]), 'pass'],
    [report([], { summary: { ...summaryOf(), exitCode: 3 } }), 'incomplete'],
    [report([], { summary: { ...summaryOf(), exitCode: 2 } }), 'incomplete'], // a crashed run
  ] as const)('of %# is %s', (r, verdict) => expect(dataValues(healthBlock(ctxOf(r)), 'verdict')).toEqual([verdict]));

  it('says problems and unchecked routes apart when both exist', () => {
    const r = report([...times(7, () => mustFix()), ...times(2, (i) => pageFinding('unreachable', { route: `/r${i}` }))]);
    expect(textOf(healthBlock(ctxOf(r)))).toContain(COPY.verdict.failAndUnchecked(7, 2));
  });

  it('counts a defect that stands on several routes once', () => {
    const shared = 'k'.repeat(64);
    const r = report([mustFix({ id: 'a', groupKey: shared, route: '/a' }), mustFix({ id: 'b', groupKey: shared, route: '/b' }), mustFix({ id: 'c', groupKey: 'c'.repeat(64) })]);
    expect(textOf(healthBlock(ctxOf(r)))).toContain(COPY.verdict.mustFixOnly(2));
  });

  it('names only the unchecked routes when nothing else must be fixed', () => {
    const r = report([pageFinding('unreachable', { route: '/r0' }), pageFinding('redirected-to-login', { route: '/r1', id: 'p1' })]);
    expect(textOf(healthBlock(ctxOf(r)))).toContain(COPY.verdict.uncheckedOnly(2));
  });

  it('counts URLs when the run is one pattern route with many URLs', () => {
    const urls = ['/p/1', '/p/2', '/p/3'].map((p) => `http://localhost:3100${p}`);
    const pages = urls.map((url) => ({ ...pass('/[[...path]]', 375, vitals(100)), url }));
    const r = report([mustFix({ id: 'm', route: '/[[...path]]' }), pageFinding('unreachable', { id: 'u', route: '/[[...path]]', url: urls[0], urls: [urls[0]!, urls[1]!] })], { pages });
    expect(textOf(healthBlock(ctxOf(r)))).toContain(COPY.verdict.failAndUnchecked(1, 2, 'URL'));
  });

  it('a clean pass says every check passed', () => {
    expect(textOf(healthBlock(ctxOf(report([]))))).toContain(COPY.verdict.passClean(1));
  });

  it('a pass with suggestions counts them and their routes', () => {
    const r = report([finding({ id: 's1', gating: false, severity: 'high', route: '/a' }), finding({ id: 's2', gating: false, severity: 'low', route: '/b' })]);
    expect(textOf(healthBlock(ctxOf(r)))).toContain(COPY.verdict.passWithSuggestions(2, 2));
  });

  it('an incomplete run says how many routes were checked, and why', () => {
    const base = report([], { pages: [pass('/a', 375, vitals(100)), pass('/b', 375, vitals(null), { skipped: 'time' })] });
    const r = { ...base, summary: { ...base.summary, exitCode: 3 as const, budgetExhausted: true } };
    const text = textOf(healthBlock(ctxOf(r)));
    expect(text).toContain(COPY.verdict.incomplete(1, 2));
    expect(text).toContain(COPY.verdict.incompleteBecause('the budget ran out before the run completed'));
  });

  describe('an incomplete run (exit 3) names its own cause, and says "stopped early" only when it did', () => {
    const incompleteOf = (over: Partial<Report['summary']>, rest: Partial<Report> = {}): string => {
      const base = report([], rest);
      return textOf(healthBlock(ctxOf({ ...base, summary: { ...base.summary, exitCode: 3 as const, ...over } })));
    };
    const STOPPED = 'The run stopped early';

    it('a flow that needs a model, with every route visited: says so, and not that the run stopped', () => {
      const text = incompleteOf({ flows: { passed: 0, healed: 0, failed: 0, skipped: 0, needModel: 1 } });
      expect(text).toContain(COPY.verdict.incompleteNeedModel(1));
      expect(text).not.toContain(STOPPED);
    });

    it('two flows that need a model are counted in the plural', () => {
      expect(incompleteOf({ flows: { passed: 0, healed: 0, failed: 0, skipped: 0, needModel: 2 } })).toContain('2 flows need a model or a cached action');
    });

    it('a check that threw on a page pass: says so, and not that the run stopped', () => {
      const pages = [pass('/a', 375, vitals(100), { incomplete: ['perf'] }), pass('/b', 375, vitals(100))];
      const text = incompleteOf({}, { pages });
      expect(text).toContain(COPY.verdict.incompleteThrew(1));
      expect(text).not.toContain(STOPPED);
    });

    it('routes that were not checked: says how many were and were not, and not that the run stopped', () => {
      const text = incompleteOf({}, { findings: [pageFinding('unreachable', { route: '/products' })] });
      expect(text).toContain(COPY.verdict.incompleteUnchecked(0, 1));
      expect(text).not.toContain(STOPPED);
    });

    it('a budget that ran out is the one that stopped the run early (control)', () => {
      expect(incompleteOf({ budgetExhausted: true })).toContain(STOPPED);
    });

    it('a spent budget does not hide a route that could not be checked for another reason (R11)', () => {
      const text = incompleteOf({ budgetExhausted: true }, { findings: [pageFinding('unreachable', { route: '/products' })] });
      expect(text).toContain(STOPPED);
      expect(text).toMatch(/because .*the budget ran out/);
      expect(text).toContain(COPY.verdict.uncheckedOnly(1)); // "1 route could not be checked"
      // control: with no page finding the budget is the only cause named
      expect(incompleteOf({ budgetExhausted: true })).not.toContain('could not be checked');
    });

    it('with more than one cause the sentence names the first and the line under it lists all of them', () => {
      const pages = [pass('/a', 375, vitals(100), { incomplete: ['perf'] })];
      const text = incompleteOf({ flows: { passed: 0, healed: 0, failed: 0, skipped: 0, needModel: 1 } }, { pages });
      expect(text).toContain(COPY.verdict.incompleteThrew(1));
      expect(text).toContain(COPY.verdict.incompleteBecause('1 page pass had a check that did not complete and 1 flow needs a model or a cached action'));
    });

    it('with a single cause named in the sentence the line under it is not repeated', () => {
      const text = incompleteOf({ flows: { passed: 0, healed: 0, failed: 0, skipped: 0, needModel: 1 } });
      expect(text).not.toContain('The run is incomplete because');
    });
  });

  it('a crashed run names the crash, as text', () => {
    const r = { ...report([]), summary: { ...summaryOf(), exitCode: 2 as const }, warnings: ['run stopped early: browser <b>closed</b>'] };
    const html = healthBlock(ctxOf(r));
    expect(textOf(html)).toContain(COPY.verdict.crashed('browser <b>closed</b>'));
    expect(html).not.toContain('<b>closed');
  });

  it('has the count phrase of the run', () => {
    expect(textOf(healthBlock(ctxOf(report([]))))).toContain('1 route at 1 screen size = 1 check');
  });
});

describe('the speed line', () => {
  it.each([
    [[slow('slow-load', 'fail')], 'fail'],
    [[slow('slow-request', 'warn')], 'warn'],
    [[slow('slow-request', 'warn'), slow('slow-load', 'fail')], 'fail'], // the worse band wins
  ] as const)('of %# has the band %s', (findings, band) => {
    expect(healthBlock(ctxOf(report([...findings])))).toContain(`data-part="speed" data-band="${band}"`);
  });

  it('is ok, and names the slowest page load in seconds, when a page has a load time and nothing is slow', () => {
    const html = healthBlock(ctxOf(report([], { pages: loaded([752, 1859]) })));
    expect(html).toContain('data-part="speed" data-band="ok"');
    expect(textOf(html)).toContain(COPY.overview.speedOk('1.9 s'));
  });

  it('has no band and says not measured when no page pass has a load time (control for the row above)', () => {
    const html = healthBlock(ctxOf(report([])));
    expect(html).toContain('data-part="speed">');
    expect(html).not.toContain('data-band');
    expect(textOf(html)).toContain(COPY.overview.speedNone);
  });

  it('names the slowest request when there is no page load time and the extras have requests', () => {
    const slowest = { method: 'GET', path: '/api/a', ms: 2500 };
    const extras: ReportExtras = { network: { pages: [networkPage('/products', 375, { slowest: [slowest] })], notAnalyzed: [] } };
    const html = healthBlock(ctxOf(report([]), extras));
    expect(html).not.toContain('data-band');
    expect(textOf(html)).toContain(COPY.overview.speedRequestOnly('2.5 s'));
  });

  it('a fail says how many, how slow and over which limit', () => {
    expect(textOf(healthBlock(ctxOf(report([slow('slow-load', 'fail')]))))).toContain(COPY.overview.speedFail(1, '12.4 s', '10 s', true));
  });

  it('a warn says how many, how slow and over which limit, and that it does not fail the run', () => {
    const text = textOf(healthBlock(ctxOf(report([slow('slow-request', 'warn'), slow('slow-request', 'warn', { id: 'w2' })]))));
    expect(text).toContain(COPY.overview.speedWarn(2, '6.2 s', '5 s'));
    expect(text).toContain('over 5 s (worst 6.2 s). This does not fail the run.');
  });

  // perf.slowWarnMs and perf.slowFailMs are config: the limits in the sentence are the ones the findings carry (B1)
  describe('with limits set in the config', () => {
    const limited = (ruleId: 'slow-load' | 'slow-request', band: 'warn' | 'fail', actual: number, threshold: number, over: Partial<Finding> = {}): Finding =>
      slow(ruleId, band, { details: { ruleId, band, actual, threshold, unit: 'ms' }, ...over });
    /** The text of the speed line alone: its `<li>` ends where the AI line begins. */
    const speedText = (findings: Finding[]): string => {
      const html = healthBlock(ctxOf(report(findings)));
      const start = html.indexOf('<li data-part="speed"');
      return textOf(html.slice(start, html.indexOf('</li>', start)));
    };

    it('a warn names the warn limit of the config, not 5 s', () => {
      const text = speedText([limited('slow-request', 'warn', 3_000, 2_000)]);
      expect(text).toContain('over 2 s (worst 3 s)');
      expect(text).not.toContain('5 s');
    });

    it('a fail names the fail limit of the config, not 10 s', () => {
      const text = speedText([limited('slow-load', 'fail', 4_500, 4_000)]);
      expect(text).toContain('over 4 s (worst 4.5 s). This fails the run.');
      expect(text).not.toContain('10 s');
    });

    it('a limit that is not a whole number of seconds is said as written in the config', () => {
      expect(speedText([limited('slow-request', 'warn', 3_000, 2_500)])).toContain('over 2.5 s (worst 3 s)');
      expect(speedText([limited('slow-request', 'warn', 900, 800)])).toContain('over 800 ms (worst 900 ms)');
    });

    it('with warnings under two limits, the sentence names the lowest, which every one of them is over', () => {
      const text = speedText([limited('slow-request', 'warn', 6_200, 5_000), limited('slow-request', 'warn', 12_000, 10_000, { id: 'pending', details: { ruleId: 'slow-request', band: 'warn', pending: true, actual: 12_000, threshold: 10_000, unit: 'ms' } })]);
      expect(text).toContain('2 pages or requests over 5 s (worst 12 s)');
    });

    it('a request from another site that is over the fail limit warns, and the line does not say nothing is over it', () => {
      // perf-audits.ts: another site past slowFailMs still only warns, with the warn limit as its threshold
      const text = speedText([limited('slow-request', 'warn', 12_000, 5_000)]);
      expect(text).toContain('over 5 s (worst 12 s)');
      expect(text).not.toMatch(/nothing is over/i);
      expect(text).toContain('This does not fail the run.');
    });

    it('a finding with no stored limit still reads as a sentence, with no limit in it', () => {
      const text = speedText([slow('slow-request', 'warn', { details: { ruleId: 'slow-request', band: 'warn', actual: 6_200, unit: 'ms' } })]);
      expect(text).toContain('1 page or request (worst 6.2 s). This does not fail the run.');
      expect(text).not.toMatch(/\b(NaN|undefined|null)\b/);
    });
  });

  // a fail-band finding gates only off a dev server, outside the baseline and on a spec that is not a draft (perf.ts, report-builder.ts)
  describe('a fail that does not gate', () => {
    const speedText = (r: Report): string => {
      const html = healthBlock(ctxOf(r));
      const start = html.indexOf('<li data-part="speed"');
      return textOf(html.slice(start, html.indexOf('</li>', start)));
    };

    it('a dev-server load of 12 s keeps the fail band and does not say the run fails, beside a passing verdict', () => {
      const r = report([slow('slow-load', 'fail', { gating: false })]);
      const html = healthBlock(ctxOf(r));
      expect(dataValues(html, 'verdict')).toEqual(['pass']);
      expect(html).toContain('data-part="speed" data-band="fail"');
      expect(speedText(r)).toContain('over 10 s (worst 12.4 s). This does not fail the run.');
      expect(speedText(r)).not.toContain('This fails the run.');
    });

    it('the same finding that gates says the run fails, beside a failing verdict (control)', () => {
      const r = report([slow('slow-load', 'fail')]);
      expect(dataValues(healthBlock(ctxOf(r)), 'verdict')).toEqual(['fail']);
      expect(speedText(r)).toContain('over 10 s (worst 12.4 s). This fails the run.');
    });

    it('a baselined fail does not gate, and says so', () => {
      const r = report([slow('slow-request', 'fail', { gating: false, status: 'baseline' })]);
      expect(speedText(r)).toContain('This does not fail the run.');
    });

    it('says the run fails when only one of two fail-band findings gates', () => {
      const r = report([slow('slow-request', 'fail', { id: 'quiet', gating: false }), slow('slow-load', 'fail')]);
      expect(speedText(r)).toContain('2 pages or requests over 10 s (worst 12.4 s). This fails the run.');
    });
  });

  it('ignores a slow finding that is suppressed', () => {
    expect(healthBlock(ctxOf(report([slow('slow-load', 'fail', { status: 'suppressed', gating: false })])))).not.toContain('data-band="fail"');
  });
});

describe('the AI line', () => {
  const coverage = {
    offered: [{ route: '/a', urls: ['http://localhost:3100/a'] }, { route: '/b', urls: ['http://localhost:3100/b'] }],
    widths: [375], runWidths: [375], notReviewable: [], leftOut: [], leftOutMore: 0,
  };
  const reviewed = (over: object = {}): Partial<Report> => ({ review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [], ...over } });
  const suggestion = { route: '/a', category: 'wording', severity: 'low', confidence: 'medium', title: 'Odd label', detail: 'The label reads oddly.', evidence: 'screenshot' } as const;
  const lineOf = (r: Report): string => textOf(partOf(healthBlock(ctxOf(r)), 'ai-line'));

  it.each([
    [{}, 'not-recorded'],
    [{ reviewStatus: { state: 'not-run', reason: 'declined', recordedAt: T } }, 'not-run'],
    [reviewed(), 'ran-empty'],
    [reviewed({ findings: [suggestion] }), 'ran'],
    [reviewed({ kind: 'judge-only' }), 'judge-only'],
  ] as const)('says the state %#: %s', (over, state) => {
    expect(healthBlock(ctxOf(report([], over)))).toContain(`data-part="ai-line" data-state="${state}"`);
  });

  it.each([
    [{}, COPY.ai.notRecorded],
    [{ reviewStatus: { state: 'not-run', reason: 'unattended', recordedAt: T } }, COPY.ai.notRun('unattended')],
    [{ reviewStatus: { state: 'not-run', reason: 'declined', recordedAt: T } }, COPY.ai.notRun('declined')],
    [reviewed({ kind: 'judge-only' }), COPY.ai.judgeOnly],
    [reviewed({ findings: [suggestion] }), COPY.ai.lineNoCoverage(1)],
    [reviewed({ findings: [suggestion], coverage: { ...coverage, reviewed: [{ route: '/a' }] } }), COPY.ai.lineRan(1, 2, 1)],
    [reviewed({ findings: [suggestion], coverage }), COPY.ai.lineRanPack(2, 1)], // the reviewer gave no list: only what the pack held is said
    [reviewed({ coverage: { ...coverage, reviewed: [{ route: '/a' }, { route: '/b' }] } }), COPY.ai.lineRanEmpty(2, 2)],
    [reviewed({ coverage }), COPY.ai.lineRanEmptyPack(2)],
  ] as const)('writes the sentence of case %#', (over, sentence) => {
    expect(lineOf(report([], over))).toContain(sentence);
  });

  // the reviewer's own list can name a route the pack did not hold: it is not one of the offered routes, so it never counts, and "N of M" never has N above M
  const two = { ...suggestion, route: '/b', title: 'Odd heading' };
  it.each([
    ['one reviewed route that was offered and one that was not', [{ route: '/a' }, { route: '/x' }], '1 of 2 routes reviewed, 2 suggestions'],
    ['a route twice (two URLs of it) beside a foreign route', [{ route: '/a', url: 'http://localhost:3100/a?p=1' }, { route: '/a', url: 'http://localhost:3100/a?p=2' }, { route: '/x' }], '1 of 2 routes reviewed, 2 suggestions'],
    ['only routes that were not offered', [{ route: '/x' }, { route: '/y' }], '0 of 2 routes reviewed, 2 suggestions'],
    ['every offered route (control)', [{ route: '/a' }, { route: '/b' }], '2 of 2 routes reviewed, 2 suggestions'],
  ] as const)('counts the routes the pack held that the reviewer reports: %s', (_name, list, sentence) => {
    const line = lineOf(report([], reviewed({ findings: [suggestion, two], coverage: { ...coverage, reviewed: list } })));
    expect(line).toContain(sentence);
  });

  it('a reviewed list that names a route the pack did not hold, with nothing to suggest, still says N of M with N at most M', () => {
    const line = lineOf(report([], reviewed({ coverage: { ...coverage, reviewed: [{ route: '/a' }, { route: '/b' }, { route: '/x' }] } })));
    expect(line).toContain('2 of 2 routes reviewed, nothing to suggest');
  });
});

describe('the dirty mark and the run details (p6)', () => {
  const gitFacts = { commit: 'a1b2c3d4'.padEnd(40, '0'), branch: 'main', dirty: true, changedFiles: 3 };

  // the "dirty" and "not compared" rows of Run details moved into the Run setup (html-run-setup-body.test.ts holds the rest of what that section shows); the mark of the health block stays
  it('a dirty run has the dirty mark in the health block, the commit and branch rows in the run details and the dirty sentence in the Run setup', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: gitFacts, app: { version: '1.4.2', source: 'package.json' } } }));
    expect(partsOf(healthBlock(ctx))).toContain('dirty');
    expect(textOf(healthBlock(ctx))).toContain(COPY.run.dirty(3));
    const facts = dataValues(runDetails(ctx), 'fact');
    for (const fact of ['commit', 'branch', 'app-version', 'tool']) expect(facts, fact).toContain(fact);
    expect(facts).not.toContain('dirty');
    expect(textOf(runDetails(ctx))).toContain(COPY.run.commit('a1b2c3d', 'main'));
    expect(textOf(runSetup(ctx))).toContain(COPY.run.dirty(3));
  });

  it('puts the provenance rows in the order of the contract, after the sign-in row', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, crawlAuth: 'user', git: gitFacts, app: { version: '1.4.2', source: 'package.json' } } }));
    expect(dataValues(runDetails(ctx), 'fact').slice(-5)).toEqual(['crawl-auth', 'commit', 'branch', 'app-version', 'tool']);
  });

  it('the commit row holds the whole commit in a title', () => {
    expect(runDetails(ctxOf(report([], { run: { ...baseRun, git: gitFacts } })))).toContain(`title="${gitFacts.commit}"`);
  });

  it.each([1, 3])('a run with %i git-lfs files that were not compared says so in the health block and in a row after the dirty row of the Run setup, and no longer in Run details', (count) => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, notCompared: count } } }));
    expect(partsOf(healthBlock(ctx))).toContain('not-compared');
    expect(textOf(healthBlock(ctx))).toContain(COPY.run.notCompared(count));
    expect(dataValues(runDetails(ctx), 'fact')).not.toContain('not-compared');
    expect(dataValues(foldOf(ctx), 'rs-fact').filter((f) => ['dirty', 'not-compared'].includes(f))).toEqual(['dirty', 'not-compared']);
    expect(textOf(runSetup(ctx))).toContain(COPY.run.notCompared(count));
  });

  it('the count words are 1 git-lfs file was and N git-lfs files were not compared', () => {
    expect(COPY.run.notCompared(1)).toBe('1 git-lfs file was not compared');
    expect(COPY.run.notCompared(3)).toBe('3 git-lfs files were not compared');
  });

  it('a run whose every changed file is git-lfs (dirty: null, filters) has the not-compared row after the dirty row, in the Run setup', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, dirty: null, changedFiles: null, notCompared: 2 }, gitReason: 'filters' } }));
    expect(dataValues(foldOf(ctx), 'rs-fact').filter((f) => ['dirty', 'not-compared'].includes(f))).toEqual(['dirty', 'not-compared']);
    expect(textOf(runSetup(ctx))).toContain(COPY.run.notCompared(2));
  });

  it.each([undefined, 0])('a run with notCompared %s shows no not-compared mark and no row (control)', (count) => {
    const git = count === undefined ? gitFacts : { ...gitFacts, notCompared: count };
    const ctx = ctxOf(report([], { run: { ...baseRun, git } }));
    expect(partsOf(healthBlock(ctx))).not.toContain('not-compared');
    expect(dataValues(foldOf(ctx), 'rs-fact')).not.toContain('not-compared');
    expect(textOf(runSetup(ctx))).not.toContain('not compared');
  });

  it('a clean run has no dirty mark, and the Run setup says that nothing is uncommitted (control)', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, dirty: false, changedFiles: 0 } } }));
    expect(partsOf(healthBlock(ctx))).not.toContain('dirty');
    expect(textOf(runSetup(ctx))).toContain(COPY.setup.clean);
    expect(textOf(runSetup(ctx))).not.toContain(COPY.run.dirty(0));
  });

  it.each(['timeout', 'error', 'index-flags', 'filters'] as const)('a run whose uncommitted changes were not read (%s) shows the commit and the branch, says so in the Run setup, and has no dirty mark', (reason) => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, dirty: null, changedFiles: null }, gitReason: reason } }));
    expect(partsOf(healthBlock(ctx))).not.toContain('dirty');
    expect(dataValues(runDetails(ctx), 'fact').filter((f) => ['commit', 'branch', 'dirty', 'git-unknown'].includes(f))).toEqual(['commit', 'branch']);
    expect(textOf(runDetails(ctx))).toContain(COPY.run.commit('a1b2c3d', 'main'));
    const text = textOf(runSetup(ctx));
    expect(text).toContain(COPY.run.dirtyUnknown(reason));
    expect(text).not.toContain(COPY.run.dirty(null));
    expect(text).not.toMatch(/\b(null|undefined)\b/);
  });

  it('a report that says dirty: null and gives no reason still has the row in the Run setup, with no placeholder in it', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, dirty: null, changedFiles: null } } }));
    expect(textOf(runSetup(ctx))).toContain(COPY.run.dirtyUnknown(undefined));
    expect(textOf(runSetup(ctx))).not.toMatch(/\b(null|undefined)\b/);
  });

  it('keeps one commit line and a link to the Run setup, which holds the rest of the git state', () => {
    const html = runDetails(ctxOf(report([], { run: { ...baseRun, git: gitFacts } })));
    expect(html).toContain('<p data-part="run-setup-link"><a href="#run-setup">Uncommitted files, settings and flags: see Run setup</a></p>');
    expect(dataValues(html, 'fact').filter((f) => ['commit', 'branch', 'dirty', 'not-compared'].includes(f))).toEqual(['commit', 'branch']);
  });

  it('a detached HEAD has a commit row and no branch row', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, branch: null, dirty: false, changedFiles: 0 } } }));
    expect(dataValues(runDetails(ctx), 'fact')).toContain('commit');
    expect(dataValues(runDetails(ctx), 'fact')).not.toContain('branch');
    expect(textOf(runDetails(ctx))).toContain(COPY.run.commit('a1b2c3d', null));
  });

  it('the tool row names the version of the smokejumper that made the run', () => {
    expect(textOf(runDetails(ctxOf(report([], { tool: { name: 'smokejumper', version: '9.8.7' } }))))).toContain(COPY.run.tool('9.8.7'));
  });

  it('a run outside a git repository says why and has no commit row or mark', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: null, gitReason: 'not-a-repo' } }));
    expect(dataValues(runDetails(ctx), 'fact')).toContain('git-unknown');
    expect(dataValues(runDetails(ctx), 'fact')).not.toContain('commit');
    expect(textOf(runDetails(ctx))).toContain(COPY.run.gitUnknown('not-a-repo'));
    expect(partsOf(healthBlock(ctx))).not.toContain('dirty');
  });

  it('a 0.2 report has none of the provenance rows and no dirty mark', () => {
    const facts = dataValues(runDetails(ctxOf(report())), 'fact');
    for (const fact of ['commit', 'branch', 'dirty', 'git-unknown', 'app-version']) expect(facts, fact).not.toContain(fact);
  });

  it('a version the AI review read from the page says it is not verified', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, app: { version: '2.14.0', source: 'ai' } } }));
    expect(textOf(runDetails(ctx))).toContain(COPY.run.app('2.14.0', 'ai'));
  });

  it('a hostile branch name is text', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, branch: ['<img src=x ', 'onerror=1>'].join('') } } }));
    expect(runDetails(ctx)).not.toContain('<img');
    expect(textOf(runDetails(ctx))).toContain('<img src=x onerror=1>');
  });

  it('names the crawl sign-in only when there was one', () => {
    expect(textOf(runDetails(ctxOf(report([], { run: { ...baseRun, crawlAuth: 'user' } }))))).toContain(COPY.run.crawlAuth('user'));
    expect(dataValues(runDetails(ctxOf(report())), 'fact')).not.toContain('crawl-auth');
  });

  it('has the start, the duration, the address, the mode and the screen sizes first', () => {
    const facts = dataValues(runDetails(ctxOf(report())), 'fact');
    expect(facts.slice(0, 5)).toEqual(['started', 'duration', 'base-url', 'mode', 'widths']);
    expect(textOf(runDetails(ctxOf(report())))).toContain('2026-12-03 12:00 UTC');
  });

  it('a green run with a dirty tree still has no must-fix mark', () => {
    const html = overviewOf(report([finding({ gating: false, severity: 'low' })], { run: { ...baseRun, git: gitFacts } }));
    expect(dataValues(html, 'verdict')).toEqual(['pass']);
    expect(dataValues(html, 'level')).not.toContain('must');
    expect(partsOf(html)).toContain('dirty');
  });
});

describe('the fix list', () => {
  it('shows the pick\'s number of fixes, most severe first, and links to the rest', () => {
    const findings = [mustFix({ id: 'a', severity: 'medium' }), ...times(6, (i) => mustFix({ id: `h${i}`, severity: 'high' })), mustFix({ id: 'c', severity: 'critical' })];
    const html = fixList(ctxOf(report(findings)));
    const shown = dataValues(html, 'fix');
    expect(shown).toHaveLength(THEME.layout.fixesShown);
    expect(shown[0]).toBe('c');
    expect(html).toContain('href="#findings?level=must"');
    expect(textOf(html)).toContain(COPY.overview.fixRest(8 - THEME.layout.fixesShown));
  });

  it('orders equal severity by the number of routes, then by id', () => {
    const wide = 'w'.repeat(64);
    const findings = [
      mustFix({ id: 'b', severity: 'high', route: '/x' }),
      mustFix({ id: 'a', severity: 'high', route: '/y' }),
      mustFix({ id: 'w1', severity: 'high', route: '/p', groupKey: wide }),
      mustFix({ id: 'w2', severity: 'high', route: '/q', groupKey: wide }),
    ];
    expect(dataValues(fixList(ctxOf(report(findings))), 'fix')).toEqual(['w1', 'a', 'b']);
  });

  it('a list that fits has no link to the rest (control)', () => {
    expect(fixList(ctxOf(report([mustFix()])))).not.toContain('href="#findings?level=must"');
  });

  it('every fix says what to do, and where', () => {
    const html = fixList(ctxOf(report([mustFix({ source: 'overflow' })])));
    expect(textOf(html)).toContain(whatToDo('overflow'));
    expect(textOf(html)).toContain('/products');
  });

  it('is one item per group, linked to the finding of the group\'s first member', () => {
    const shared = 'g'.repeat(64);
    const html = fixList(ctxOf(report([mustFix({ id: 'first', groupKey: shared, route: '/a' }), mustFix({ id: 'second', groupKey: shared, route: '/b' })])));
    expect(dataValues(html, 'fix')).toEqual(['first']);
    expect(html).toContain('href="#finding-first"');
    expect(html).not.toContain('finding-second');
  });

  it('a group over several routes names the first route and the number of routes, and no URL count of its own', () => {
    const shared = 'g'.repeat(64);
    const members = ['/a', '/b', '/c'].map((route, i) => mustFix({ id: `m${i}`, groupKey: shared, route, url: `http://localhost:3100${route}` }));
    const text = textOf(fixList(ctxOf(report(members))));
    expect(text).toContain('/a seen on 3 routes');
    expect(text).not.toMatch(/\d+ URLs?\)/);
  });

  it('says how many URLs a pattern route stands for', () => {
    const urls = Array.from({ length: 8 }, (_, i) => `http://localhost:3100/p/${i}`);
    const html = fixList(ctxOf(report([mustFix({ route: '/[[...path]]', url: urls[0]!, urls })])));
    expect(textOf(html)).toContain(COPY.overview.whereUrls('/[[...path]]', 8));
  });

  it('on a pass lists the Should fix findings under the title Suggestions, and leaves out what is only worth a look', () => {
    const html = fixList(ctxOf(report([finding({ id: 's', gating: false, severity: 'high' }), finding({ id: 'l', gating: false, severity: 'low' })])));
    expect(html).toContain('data-list="suggestions"');
    expect(textOf(html)).toContain(COPY.overview.fixTitleSuggestions);
    expect(dataValues(html, 'fix')).toEqual(['s']);
  });

  it('on a fail is titled Fix these first, has no suggestions list, and leaves out the Should fix findings (control)', () => {
    const html = fixList(ctxOf(report([mustFix({ id: 'm' }), finding({ id: 's', gating: false, severity: 'high' })])));
    expect(html).not.toContain('data-list');
    expect(textOf(html)).toContain(COPY.overview.fixTitle);
    expect(dataValues(html, 'fix')).toEqual(['m']);
  });

  it.each([
    ['no finding', report([])],
    ['only findings worth a look', report([finding({ gating: false, severity: 'low' })])],
  ])('with %s there is the all-clear and no list', (_label, r) => {
    const html = fixList(ctxOf(r));
    expect(partsOf(html)).toEqual(['all-clear']);
    expect(textOf(html)).toContain(COPY.overview.allClear);
  });

  it('shows the route as text', () => {
    const html = fixList(ctxOf(report([mustFix({ route: '<img src=x onerror=1>' })])));
    expect(html).not.toContain('<img');
    expect(textOf(html)).toContain('<img src=x onerror=1>');
  });

  it('a green run has no must-fix mark and still shows the secret callout', () => {
    const html = overviewOf(report([secretFinding(), finding({ gating: false, severity: 'low' })]));
    expect(dataValues(html, 'verdict')).toEqual(['pass']);
    expect(dataValues(html, 'level')).not.toContain('must');
    expect(partsOf(html)).toContain('secret-callout');
  });
});

describe('criticality of a route (D336)', () => {
  const specs: RouteSpecFacts[] = [{ route: '/checkout', criticality: 'high' }, { route: '/about', criticality: 'low' }];

  it('among equally severe fixes the one on a high-criticality route comes first, and both carry their chip', () => {
    const findings = [mustFix({ id: 'a', severity: 'high', route: '/about' }), mustFix({ id: 'b', severity: 'high', route: '/checkout' })];
    const html = fixList(ctxOf(report(findings), { specs }));
    expect(dataValues(html, 'fix')).toEqual(['b', 'a']);
    expect(dataValues(html, 'criticality')).toEqual(['high', 'low']);
    expect(textOf(html)).toContain(COPY.specs.criticality.high);
  });

  it('severity still comes before criticality', () => {
    const findings = [mustFix({ id: 'b', severity: 'high', route: '/checkout' }), mustFix({ id: 'c', severity: 'critical', route: '/about' })];
    expect(dataValues(fixList(ctxOf(report(findings), { specs })), 'fix')).toEqual(['c', 'b']);
  });

  it('a group takes the criticality of its most critical route', () => {
    const shared = 'z'.repeat(64);
    const findings = [
      mustFix({ id: 'plain', severity: 'high', route: '/plain' }),
      mustFix({ id: 'g1', severity: 'high', route: '/about', groupKey: shared }),
      mustFix({ id: 'g2', severity: 'high', route: '/checkout', groupKey: shared }),
    ];
    const html = fixList(ctxOf(report(findings), { specs }));
    expect(dataValues(html, 'fix')).toEqual(['g1', 'plain']); // two routes beat one; and the group's chip is the highest of its routes
    expect(dataValues(html, 'criticality')).toEqual(['high']);
  });

  it('with no spec facts the fix list has no criticality chip (control)', () => {
    expect(dataValues(fixList(ctxOf(report([mustFix({ route: '/checkout' })]))), 'criticality')).toEqual([]);
  });

  it('a route of normal criticality, or with no fact, has no chip', () => {
    const facts: RouteSpecFacts[] = [{ route: '/products', criticality: 'normal' }];
    expect(dataValues(fixList(ctxOf(report([mustFix()]), { specs: facts })), 'criticality')).toEqual([]);
    expect(dataValues(fixList(ctxOf(report([mustFix({ route: '/unknown' })]), { specs })), 'criticality')).toEqual([]);
  });
});

describe('the counts by kind and by route', () => {
  const asks = (html: string, name: string): string => partOf(html, name);

  it('count and never list: a row per category with a finding, a count per level, a link to the category', () => {
    const html = kindTable(ctxOf(report([finding({ source: 'a11y', gating: true }), finding({ source: 'a11y', gating: true }), finding({ source: 'console' })])));
    expect(dataValues(html, 'category')).toEqual(['a11y', 'errors']);
    expect(dataValues(html, 'finding')).toEqual([]);
    expect(html).toContain('href="#findings?cat=a11y"');
    expect(html).toContain('href="#findings?cat=errors"');
    expect(textOf(asks(html, 'by-kind'))).toContain('2'); // two a11y problems that must be fixed
  });

  it('only the levels that have a finding have a column, so a green run has no Must fix mark', () => {
    const html = kindTable(ctxOf(report([secretFinding(), finding({ id: 'l', gating: false, severity: 'low' })])));
    expect(dataValues(html, 'level').filter((l, i, all) => all.indexOf(l) === i).sort()).toEqual(['look', 'should']);
  });

  it('a suppressed finding is counted nowhere', () => {
    expect(kindTable(ctxOf(report([finding({ status: 'suppressed', gating: false })])))).toBe('');
  });

  it('with no finding there is neither table', () => {
    expect(kindTable(ctxOf(report([])))).toBe('');
  });

  it('by route, the route with more findings comes first, then the more critical one', () => {
    const specs: RouteSpecFacts[] = [{ route: '/checkout', criticality: 'high' }, { route: '/about', criticality: 'low' }];
    const findings = [
      finding({ id: 'a1', route: '/about', groupKey: 'a1' }),
      finding({ id: 'p1', route: '/plain', groupKey: 'p1' }),
      finding({ id: 'c1', route: '/checkout', groupKey: 'c1' }),
      finding({ id: 'm1', route: '/many', groupKey: 'm1' }),
      finding({ id: 'm2', route: '/many', groupKey: 'm2' }),
    ];
    const html = asks(kindTable(ctxOf(report(findings), { specs })), 'by-route');
    const text = textOf(html);
    const order = ['/many', '/checkout', '/plain', '/about'].map((route) => text.indexOf(route));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(dataValues(html, 'criticality')).toEqual(['high', 'low']);
  });

  it('by route lists at most the routes of the Overview, and links each to its findings', () => {
    const findings = times(OVERVIEW_ROUTES + 3, (i) => finding({ id: `r${i}`, groupKey: `r${i}`, route: `/r${i}` }));
    const html = asks(kindTable(ctxOf(report(findings))), 'by-route');
    expect(html.match(/href="#findings\?route=/g)).toHaveLength(OVERVIEW_ROUTES);
    expect(html).toContain('href="#findings?route=%2Fr0"');
  });

  it('by route holds no category row of its own', () => {
    const html = kindTable(ctxOf(report([finding({ source: 'a11y' })])));
    expect(dataValues(html.slice(html.indexOf('data-part="by-route"')), 'category')).toEqual([]);
  });
});

describe('the secret callout', () => {
  it('is on a run with a leaked secret and says where', () => {
    const html = secretCallout(ctxOf(report([secretFinding()])));
    expect(partsOf(html)).toEqual(['secret-callout']);
    expect(textOf(html)).toContain(COPY.overview.secretTitle);
    expect(textOf(html)).toContain(COPY.overview.secretWhat['secret-in-page']);
    expect(html).toContain('href="#finding-secret1"');
    expect(textOf(html)).toContain(COPY.overview.secretLink);
  });

  it('counts the secrets in its heading and its link when there are several', () => {
    const html = secretCallout(ctxOf(report([secretFinding(), secretFinding({ id: 'secret2', details: { ruleId: 'secret-in-url' } })])));
    expect(textOf(html)).toContain(COPY.overview.secretTitleMany(2));
    expect(textOf(html)).toContain(COPY.overview.secretLinkMany(2));
    expect(textOf(html)).not.toContain(COPY.overview.secretTitle);
  });

  it.each([
    ['no finding', report([])],
    ['a secret that is suppressed', report([secretFinding({ status: 'suppressed' })])],
    ['another security finding', report([secretFinding({ details: { ruleId: 'cookie-flags' } })])],
  ])('is absent with %s', (_label, r) => expect(secretCallout(ctxOf(r))).toBe(''));
});

describe('what limited the run', () => {
  it.each<[Partial<Report>, string]>([
    [{ run: { ...baseRun, crawl: { maxPages: 50, moreFound: 12 } } }, 'page-limit'],
    [{ run: { ...baseRun, safety: { skippedPaths: ['/logout'], more: 0 } } }, 'safety'],
    [{ pages: [pass('/a', 375, vitals(1)), pass('/b', 375, vitals(null), { skipped: 'time' })] }, 'time'],
  ])('is read from data: %#', (over, limit) => {
    expect(dataValues(limitsBlock(ctxOf(report([], over))), 'limit')).toEqual([limit]);
  });

  it('says the page limit and what to do', () => {
    const r = report([], { run: { ...baseRun, crawl: { maxPages: 60, moreFound: 14 } } });
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.pageLimit(60, 14, 1000));
  });

  it('a crawl that found nothing beyond its limit has no page-limit line (control)', () => {
    expect(limitsBlock(ctxOf(report([], { run: { ...baseRun, crawl: { maxPages: 50, moreFound: 0 } } })))).toBe('');
  });

  it('names the skipped paths, and how many more there were', () => {
    const r = report([], { run: { ...baseRun, safety: { skippedPaths: ['/logout', '/delete'], more: 3 } } });
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.safety(['/logout', '/delete', '3 more']));
  });

  it('counts the checks skipped for time', () => {
    const r = report([], { pages: [pass('/a', 375, vitals(1)), pass('/b', 375, vitals(null), { skipped: 'time' }), pass('/c', 375, vitals(null), { skipped: 'time' })] });
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.limitTime(2, 0));
  });

  it('calls a skipped user journey a user journey, not a check, as the run line does (F15)', () => {
    const r = report([], { pages: [pass('/a', 375, vitals(null), { skipped: 'time' }), pass('/b', 375, vitals(null), { skipped: 'time', kind: 'flows' }), pass('/c', 375, vitals(null), { skipped: 'time', kind: 'flows' })] });
    const text = textOf(limitsBlock(ctxOf(r)));
    expect(text).toContain('1 check and 2 user journeys skipped because the time ran out.');
    const onlyJourney = report([], { pages: [pass('/a', 375, vitals(null), { skipped: 'time', kind: 'flows' })] });
    expect(textOf(limitsBlock(ctxOf(onlyJourney)))).toContain('1 user journey skipped because the time ran out.');
    expect(textOf(limitsBlock(ctxOf(onlyJourney)))).not.toContain('check');
  });

  it('a warning text alone limits nothing', () => {
    expect(limitsBlock(ctxOf(report([], { warnings: ['page limit reached: checked 50 pages and found at least 12 more'] })))).toBe('');
  });

  it('counts the routes that could not be checked, by what went wrong', () => {
    const r = report([pageFinding('redirected-to-login', { id: 'p1', route: '/a' }), pageFinding('unreachable', { id: 'p2', route: '/b' })]);
    const html = limitsBlock(ctxOf(r));
    expect(dataValues(html, 'limit')).toEqual(['not-checked']);
    expect(textOf(html)).toContain(COPY.overview.notChecked(2, 'route', `1 ${COPY.overview.kindWord['redirected-to-login']}, 1 ${COPY.overview.kindWord.unreachable}`));
  });

  it('counts a route that failed at several widths once', () => {
    const r = report([pageFinding('unreachable', { id: 'p1', route: '/a', groupKey: 'a'.repeat(64) }), pageFinding('unreachable', { id: 'p2', route: '/a', groupKey: 'a'.repeat(64), viewports: [768] })]);
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.notChecked(1, 'route', `1 ${COPY.overview.kindWord.unreachable}`));
  });

  it('reads the kind of a 0.2 finding from its message', () => {
    const r = report([pageFinding(undefined, { message: 'Page did not load: page.goto: Timeout 30000ms exceeded.' })]);
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.kindWord.unreachable);
  });

  it('counts URLs for a pattern route', () => {
    const urls = ['/p/1', '/p/2', '/p/3'].map((p) => `http://localhost:3100${p}`);
    const pages = urls.map((url) => ({ ...pass('/[[...path]]', 375, vitals(100)), url }));
    const r = report([pageFinding('unreachable', { route: '/[[...path]]', url: urls[0], urls: [urls[0]!, urls[1]!] })], { pages });
    expect(textOf(limitsBlock(ctxOf(r)))).toContain(COPY.overview.notChecked(2, 'URL', `2 ${COPY.overview.kindWord.unreachable}`));
  });

  it('a suppressed page finding limits nothing', () => {
    expect(limitsBlock(ctxOf(report([pageFinding('unreachable', { status: 'suppressed', gating: false })])))).toBe('');
  });
});

describe('the AI status', () => {
  const coverage = {
    offered: [{ route: '/a', urls: ['http://localhost:3100/a'] }, { route: '/b', urls: ['http://localhost:3100/b'] }],
    widths: [375], runWidths: [375], notReviewable: [], leftOut: [], leftOutMore: 0, reviewed: [{ route: '/a' }],
  };

  it('has a row for the review and one for the analysis, each with its state', () => {
    const r = report([], { analysisStats: { computedAt: T, passes: 6, flags: 0 } });
    const html = aiStatus(ctxOf(r));
    expect(dataValues(html, 'state')).toEqual(['not-recorded', 'nothing-odd']);
    expect(textOf(html)).toContain(COPY.ai.notRecorded);
    expect(textOf(html)).toContain(COPY.analysis.nothingOdd);
  });

  it('says what was offered and what the reviewer says it reviewed, in one line, when stored', () => {
    const r = report([], { review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [], coverage } });
    const html = aiStatus(ctxOf(r));
    const offered = COPY.review.offered(2, 2, [375]);
    const reviewed = COPY.review.reviewedCount(1, 1);
    // one line: the two sentences share one muted span after one line break, and no other break or span follows the sentence
    expect(html).toContain(`<br><span class="muted">${offered}; ${reviewed}</span>`);
    expect(html.match(/<br>/g)).toHaveLength(1);
  });

  it('says only what was offered when the reviewer gave no list of what it reviewed (control)', () => {
    const { reviewed: _none, ...offeredOnly } = coverage;
    const r = report([], { review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [], coverage: offeredOnly } });
    const html = aiStatus(ctxOf(r));
    expect(html).toContain(`<br><span class="muted">${COPY.review.offered(2, 2, [375])}</span>`);
    expect(textOf(html)).not.toContain('Reviewed (reported');
  });

  it('says nothing of coverage when none is stored (control)', () => {
    const text = textOf(aiStatus(ctxOf(report([], { review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [] } }))));
    expect(text).not.toContain('Offered');
  });

  it.each([
    [{ analysisStats: { computedAt: T, passes: 6, flags: 30 } }, COPY.analysis.flagged(30)],
    [{}, COPY.analysis.notComputed],
  ] as const)('writes the analysis sentence of case %#', (over, sentence) => {
    expect(textOf(aiStatus(ctxOf(report([], over))))).toContain(sentence);
  });
});

describe('the spec refresh row (D336)', () => {
  const started = { run: { ...baseRun, startedAt: '2026-12-19T10:00:00.000Z' } };
  const rowOf = (specs: RouteSpecFacts[]): string => aiStatus(ctxOf(report([], started), { specs }));

  it('counts fresh, stale and never-refreshed specs, and is stale when one is', () => {
    const html = rowOf([{ route: '/a', reviewed: { at: '2026-12-01' } }, { route: '/b', reviewed: { at: '2026-06-01' } }, { route: '/c' }]);
    expect(html).toContain('data-part="spec-refresh" data-reviewed="stale"');
    expect(textOf(html)).toContain(COPY.specs.refresh({ total: 3, fresh: 1, stale: 1, never: 1 }));
  });

  it('is fresh when none is stale and one is fresh', () => {
    expect(rowOf([{ route: '/a', reviewed: { at: '2026-12-01' } }, { route: '/c' }])).toContain('data-part="spec-refresh" data-reviewed="fresh"');
  });

  it('has no attribute when no spec was ever refreshed', () => {
    const html = rowOf([{ route: '/a' }, { route: '/b' }]);
    expect(html).toContain('data-part="spec-refresh">');
    expect(html).not.toContain('data-reviewed');
  });

  it('measures against the start of the run, not the day the page is made', () => {
    const early = aiStatus(ctxOf(report([], { run: { ...baseRun, startedAt: '2026-06-02T10:00:00.000Z' } }), { specs: [{ route: '/b', reviewed: { at: '2026-06-01' } }] }));
    expect(early).toContain('data-reviewed="fresh"');
  });

  it('a run with no spec facts has no spec-refresh row (control)', () => {
    expect(partsOf(aiStatus(ctxOf(report())))).not.toContain('spec-refresh');
    expect(partsOf(aiStatus(ctxOf(report(), { specs: [] })))).not.toContain('spec-refresh');
  });

  it('never calls a spec reviewed, out of date or in need of a review', () => {
    const text = textOf(rowOf([{ route: '/a', reviewed: { at: '2026-01-01' } }]));
    expect(text).not.toMatch(/reviewed|out of date|needs a review|not reviewed/i);
    expect(text).toContain('last changed by an AI refresh');
  });

  // the colour is read from the page in report-page.browser.test.ts ("the stale spec-refresh row is in the muted ink"); this reads the words
  it('the stale sentence names no warning', () => {
    expect(COPY.specs.refresh({ total: 1, fresh: 0, stale: 1, never: 0 })).not.toMatch(/warn|fail|must/i);
  });
});

describe('the Overview of a 300-route crawl', () => {
  it('stays within its share and lists only what its limits allow', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'overview')).toBeLessThan(TAB_BUDGET_KB.overview);
    const overview = tab(html, 'overview');
    expect(dataValues(overview, 'fix')).toHaveLength(THEME.layout.fixesShown);
    expect(partOf(overview, 'by-route').match(/href="#findings\?route=/g)?.length ?? 0).toBeLessThanOrEqual(OVERVIEW_ROUTES);
  });
});
