import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import type { ReportExtras } from '../src/html/extras';
import { flagBox } from '../src/html/parts';
import { bandGeometry, fmtMetric, metricCells, referenceFor, refLabel, routesOf, valueAt, valueCells, worstOf, type Reference } from '../src/html/references';
import { healthBlock } from '../src/html/tab-overview';
import { dataValues, finding, PERF, report, textOf } from './helpers';
import { ctxOf, overviewOf, pass, vitals, withPages, networkPage, perfFinding, baseRun, T, summaryOf, times, mustFix, secretFinding, pageFinding, partsOf } from './html-overview-shared';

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

describe('the order of the Overview', () => {
  const referenceLike = (): Report =>
    report([mustFix(), secretFinding()], {
      run: { ...baseRun, crawl: { maxPages: 50, moreFound: 12 } },
      review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [] },
    });

  it('the parts come in the fixed order', () => {
    const order = partsOf(overviewOf(referenceLike())).filter((p) => ['health', 'fix-list', 'run-setup', 'by-kind', 'secret-callout', 'limits', 'ai-status'].includes(p));
    expect(order).toEqual(['health', 'fix-list', 'run-setup', 'by-kind', 'secret-callout', 'limits', 'ai-status']);
  });

  // Task 15 (D364): on a green run the suggestions can fill the page, and a leaked secret must still be on the first screen, so the callout
  // comes straight after the health block there; on a failing run it keeps its place after the kinds
  it('on a green run the secret callout follows the health block and comes before the suggestions', () => {
    const green = report([secretFinding(), finding({ gating: false, severity: 'medium', route: '/other' })]);
    expect(dataValues(overviewOf(green), 'verdict')).toEqual(['pass']); // control: the run is green
    const order = partsOf(overviewOf(green)).filter((p) => ['health', 'fix-list', 'by-kind', 'secret-callout'].includes(p));
    expect(order).toEqual(['health', 'secret-callout', 'fix-list', 'by-kind']);
  });

  it('a run with nothing to report still has the health block, the all-clear and the run setup, and none of the optional parts (control)', () => {
    const present = partsOf(overviewOf(report([])));
    expect(present).toEqual(expect.arrayContaining(['health', 'all-clear', 'ai-status', 'run-setup']));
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

    it('a flow stopped by an ambiguous name is not said to need a model', () => {
      const text = incompleteOf({ flows: { passed: 0, healed: 0, failed: 0, skipped: 0, needModel: 1, ambiguous: 1 } });
      expect(text).toContain(COPY.verdict.incompleteAmbiguous(1));
      expect(text).not.toContain('a model');
      expect(text).not.toContain(STOPPED);
    });

    it('one that needs a model beside one with an ambiguous name: each is counted once', () => {
      const text = incompleteOf({ flows: { passed: 0, healed: 0, failed: 0, skipped: 0, needModel: 3, ambiguous: 2 } });
      expect(text).toContain(COPY.verdict.incompleteNeedModel(1));
      expect(text).toContain(COPY.verdict.incompleteBecause('1 flow needs a model or a cached action and 2 flows are stopped by a name that several elements have'));
    });


    it('a check that threw on a page pass: says so, and not that the run stopped', () => {
      const pages = [pass('/a', 375, vitals(100), { incomplete: ['perf'] }), pass('/b', 375, vitals(100))];
      const text = incompleteOf({}, { pages });
      expect(text).toContain(COPY.verdict.incompleteThrew(1));
      expect(text).not.toContain(STOPPED);
    });

    it('unread links of a crawl start page: says that, and names no flow or check that did not happen', () => {
      const text = incompleteOf({}, { pages: [pass('/a', 375, vitals(100), { incomplete: ['links'] })] });
      expect(text).toContain('The links of the start page could not be read, so no other page was looked for.');
      expect(text).not.toContain('a model');
      expect(text).not.toContain('did not complete');
      expect(text).not.toContain(STOPPED);
    });

    it('links of a signed-in crawl that all left the site: says the sign-in may be lost, and names no flow or check that did not happen', () => {
      const text = incompleteOf({}, { pages: [pass('/a', 375, vitals(100), { incomplete: ['sign-in'] })] });
      expect(text).toContain('Every link was sent to another site, so no linked page was checked. The sign-in may be lost: sign in again and run again.');
      expect(text).not.toContain('a model');
      expect(text).not.toContain('did not complete');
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
