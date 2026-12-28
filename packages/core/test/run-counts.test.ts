import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '../src/index';
import { countPhrase, countRun, fixCounts, judgmentSummary, type RunCounts } from '../src/index';

function page(route: string, url: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  return { route, url, viewport, kind: 'page', status: 200, durationMs: 10, metrics: {}, ...over };
}
function flow(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  return page(route, route, viewport, { kind: 'flows', specId: 'spec', ...over });
}
function finding(over: Partial<Finding>): Finding {
  return {
    id: 'a'.repeat(12), fingerprint: 'a'.repeat(64), source: 'overflow', severity: 'high', status: 'new', gating: true,
    route: '/a', url: 'http://localhost/a', viewports: [375], message: 'm', evidence: {}, ...over,
  };
}
function journey(flowId: string, status: Report['flows'][number]['status'], over: Partial<Report['flows'][number]> = {}): Report['flows'][number] {
  return { specId: 'spec', route: '/a', flowId, viewport: 1440, status, attempts: 1, steps: [], modelCalls: 0, durationMs: 10, ...over };
}
type Counted = Pick<Report, 'pages' | 'findings' | 'flows'>;
function reportWith(over: Pick<Report, 'pages' | 'findings'> & { flows?: Report['flows'] }): Counted {
  return { flows: [], ...over };
}
const NONE = { passed: 0, failed: 0, skipped: 0 };

describe('countPhrase', () => {
  it.each<[RunCounts, string]>([
    [{ routes: 35, urls: 35, widths: [375, 768, 1440], pageChecks: 105, journeys: { passed: 6, failed: 2, skipped: 0 }, notChecked: 2, redirected: 0 }, '35 routes at 3 screen sizes = 105 checks, plus 8 user journeys (6 passed, 2 failed)'],
    [{ routes: 1, urls: 1, widths: [1440], pageChecks: 1, journeys: NONE, notChecked: 0, redirected: 0 }, '1 route at 1 screen size = 1 check'],
    [{ routes: 4, urls: 212, widths: [375, 1440], pageChecks: 424, journeys: { passed: 1, failed: 0, skipped: 0 }, notChecked: 0, redirected: 0 }, '4 routes (212 URLs) at 2 screen sizes = 424 checks, plus 1 user journey (1 passed)'],
    [{ routes: 35, urls: 35, widths: [375, 768, 1024, 1440], pageChecks: 98, journeys: NONE, notChecked: 0, redirected: 0 }, '35 routes at 4 screen sizes, 98 checks'],
    [{ routes: 0, urls: 0, widths: [], pageChecks: 0, journeys: NONE, notChecked: 0, redirected: 0 }, '0 routes checked'],
  ])('countPhrase(%j) is %s', (counts, phrase) => expect(countPhrase(counts)).toBe(phrase));

  it('says one URL per route is not a separate count, and one check is singular', () => {
    expect(countPhrase({ routes: 2, urls: 2, widths: [375], pageChecks: 1, journeys: NONE, notChecked: 1, redirected: 0 })).toBe('2 routes at 1 screen size, 1 check');
  });

  it('keeps the flow count when no page check ran', () => {
    expect(countPhrase({ routes: 1, urls: 1, widths: [375], pageChecks: 0, journeys: { passed: 0, failed: 1, skipped: 1 }, notChecked: 1, redirected: 0 })).toBe(
      '0 page checks, plus 2 user journeys (1 failed, 1 skipped)',
    );
  });
});

describe('judgmentSummary', () => {
  const judged = (invariant: string, verdict: 'pass' | 'fail' | 'unsure' | 'skipped-budget') => ({ specId: 'pricing', invariant, verdict });

  it('counts a verdict of the review in place of the one of the run for the same invariant, and adds the others', () => {
    const run = [judged('a', 'skipped-budget'), judged('b', 'fail')];
    const review = [judged('a', 'pass'), judged('c', 'unsure')];
    expect(judgmentSummary(run, review)).toEqual({ pass: 1, fail: 1, unsure: 1, skipped: 0 });
    // control: without the review these are the counts of the run
    expect(judgmentSummary(run, [])).toEqual({ pass: 0, fail: 1, unsure: 0, skipped: 1 });
  });
});

describe('countRun', () => {
  it('counts routes, URLs, widths, checks, journeys and routes that could not be checked', () => {
    const report = reportWith({
      pages: [page('/a', '/a', 375), page('/a', '/a', 1440), page('/p/[id]', '/p/1', 375), page('/p/[id]', '/p/2', 375), flow('/a', 1440)],
      findings: [finding({ source: 'page', route: '/p/[id]' }), finding({ source: 'page', route: '/a', status: 'suppressed' })],
      flows: [journey('buy', 'passed')],
    });
    expect(countRun(report)).toEqual({ routes: 2, urls: 3, widths: [375, 1440], pageChecks: 4, journeys: { passed: 1, failed: 0, skipped: 0 }, notChecked: 1, redirected: 0 });
  });

  it('counts each flow of a route once, not the one pass that ran them', () => {
    const report = reportWith({
      pages: [page('/a', '/a', 375), flow('/a', 1440)],
      findings: [],
      flows: [journey('one', 'passed'), journey('two', 'healed'), journey('three', 'failed'), journey('four', 'error'), journey('five', 'skipped-budget'), journey('six', 'skipped-no-model')],
    });
    expect(countRun(report).journeys).toEqual({ passed: 2, failed: 2, skipped: 2 });
  });

  it('counts a flow listed at two widths once, by the worse of the two', () => {
    const report = reportWith({ pages: [], findings: [], flows: [journey('buy', 'passed', { viewport: 375 }), journey('buy', 'failed')] });
    expect(countRun(report).journeys).toEqual({ passed: 0, failed: 1, skipped: 0 });
  });

  it('does not count a pass that was skipped for time as a check', () => {
    const report = reportWith({
      pages: [page('/a', '/a', 375), page('/a', '/a', 1440, { skipped: 'time' }), page('/b', '/b', 375, { skipped: 'time' }), flow('/a', 1440, { skipped: 'time' })],
      findings: [],
    });
    // /a ran at one width, /b never ran: 1 check, /b is not checked, and the phrase cannot claim 2 routes x 2 widths = 4
    expect(countRun(report)).toEqual({ routes: 2, urls: 2, widths: [375, 1440], pageChecks: 1, journeys: NONE, notChecked: 1, redirected: 0 });
    expect(countPhrase(countRun(report))).toBe('2 routes at 2 screen sizes, 1 check');
  });

  it('lists widths ascending whatever the order of the passes', () => {
    const report = reportWith({ pages: [page('/a', '/a', 1440), page('/a', '/a', 375), page('/a', '/a', 768)], findings: [] });
    expect(countRun(report).widths).toEqual([375, 768, 1440]);
  });

  it('counts a route with an unsuppressed page finding once, and a baseline one too', () => {
    const report = reportWith({
      pages: [page('/a', '/a', 375), page('/a', '/a', 1440), page('/b', '/b', 375), page('/c', '/c', 375)],
      findings: [finding({ source: 'page', route: '/a' }), finding({ source: 'page', route: '/a', viewports: [1440] }), finding({ source: 'page', route: '/b', status: 'baseline' })],
    });
    expect(countRun(report).notChecked).toBe(2);
  });

  it('does not count a finding of another check as a route that could not be checked', () => {
    const report = reportWith({ pages: [page('/a', '/a', 375)], findings: [finding({ source: 'a11y', route: '/a' })] });
    expect(countRun(report).notChecked).toBe(0);
  });

  it('is all zeros for a run with no pages', () => {
    expect(countRun(reportWith({ pages: [], findings: [] }))).toEqual({ routes: 0, urls: 0, widths: [], pageChecks: 0, journeys: NONE, notChecked: 0, redirected: 0 });
  });
});

describe('fixCounts', () => {
  it.each<[string, Partial<Finding>[], { mustFix: number; shouldFix: number }]>([
    ['a gating finding is must fix', [{ gating: true, severity: 'high', status: 'new' }], { mustFix: 1, shouldFix: 0 }],
    ['a non-gating medium finding is should fix, a baseline one too', [{ gating: false, severity: 'medium', status: 'baseline' }], { mustFix: 0, shouldFix: 1 }],
    ['a non-gating low finding is neither', [{ gating: false, severity: 'low', status: 'new' }], { mustFix: 0, shouldFix: 0 }],
    ['a non-gating info finding is neither', [{ gating: false, severity: 'info', status: 'new' }], { mustFix: 0, shouldFix: 0 }],
    ['a non-gating critical finding is should fix', [{ gating: false, severity: 'critical', status: 'new' }], { mustFix: 0, shouldFix: 1 }],
    ['a non-gating high finding is should fix', [{ gating: false, severity: 'high', status: 'new' }], { mustFix: 0, shouldFix: 1 }],
    ['a suppressed finding counts in neither, whatever its severity', [{ gating: false, severity: 'critical', status: 'suppressed' }], { mustFix: 0, shouldFix: 0 }],
    ['a suppressed finding is tested before gating, as levelOf does', [{ gating: true, severity: 'high', status: 'suppressed' }], { mustFix: 0, shouldFix: 0 }],
    ['no finding is none of both', [], { mustFix: 0, shouldFix: 0 }],
    [
      'a mix is summed one by one',
      [
        { gating: true, severity: 'critical' },
        { gating: true, severity: 'low' },
        { gating: false, severity: 'medium' },
        { gating: false, severity: 'low' },
        { gating: true, status: 'suppressed' },
      ],
      { mustFix: 2, shouldFix: 1 },
    ],
  ])('%s', (_name, findings, expected) => {
    expect(fixCounts({ findings: findings.map((over) => finding(over)) })).toEqual(expected);
  });
});
