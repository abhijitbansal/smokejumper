import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '../src/index';
import { countPhrase, countRun, fixCounts, type RunCounts } from '../src/index';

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
function reportWith(over: Pick<Report, 'pages' | 'findings'>): Pick<Report, 'pages' | 'findings'> {
  return over;
}

describe('countPhrase', () => {
  it.each<[RunCounts, string]>([
    [{ routes: 35, urls: 35, widths: [375, 768, 1440], pageChecks: 105, flowPasses: 2, notChecked: 2 }, '35 routes at 3 screen sizes = 105 checks, plus 2 user journeys'],
    [{ routes: 1, urls: 1, widths: [1440], pageChecks: 1, flowPasses: 0, notChecked: 0 }, '1 route at 1 screen size = 1 check'],
    [{ routes: 4, urls: 212, widths: [375, 1440], pageChecks: 424, flowPasses: 1, notChecked: 0 }, '4 routes (212 URLs) at 2 screen sizes = 424 checks, plus 1 user journey'],
    [{ routes: 35, urls: 35, widths: [375, 768, 1024, 1440], pageChecks: 98, flowPasses: 0, notChecked: 0 }, '35 routes at 4 screen sizes, 98 checks'],
    [{ routes: 0, urls: 0, widths: [], pageChecks: 0, flowPasses: 0, notChecked: 0 }, '0 routes checked'],
  ])('countPhrase(%j) is %s', (counts, phrase) => expect(countPhrase(counts)).toBe(phrase));

  it('says one URL per route is not a separate count, and one check is singular', () => {
    expect(countPhrase({ routes: 2, urls: 2, widths: [375], pageChecks: 1, flowPasses: 0, notChecked: 1 })).toBe('2 routes at 1 screen size, 1 check');
  });

  it('keeps the flow count when no page check ran', () => {
    expect(countPhrase({ routes: 1, urls: 1, widths: [375], pageChecks: 0, flowPasses: 2, notChecked: 1 })).toBe('0 page checks, plus 2 user journeys');
  });
});

describe('countRun', () => {
  it('counts routes, URLs, widths, checks, journeys and routes that could not be checked', () => {
    const report = reportWith({
      pages: [page('/a', '/a', 375), page('/a', '/a', 1440), page('/p/[id]', '/p/1', 375), page('/p/[id]', '/p/2', 375), flow('/a', 1440)],
      findings: [finding({ source: 'page', route: '/p/[id]' }), finding({ source: 'page', route: '/a', status: 'suppressed' })],
    });
    expect(countRun(report)).toEqual({ routes: 2, urls: 3, widths: [375, 1440], pageChecks: 4, flowPasses: 1, notChecked: 1 });
  });

  it('does not count a pass that was skipped for time as a check', () => {
    const report = reportWith({
      pages: [page('/a', '/a', 375), page('/a', '/a', 1440, { skipped: 'time' }), page('/b', '/b', 375, { skipped: 'time' }), flow('/a', 1440, { skipped: 'time' })],
      findings: [],
    });
    // /a ran at one width, /b never ran: 1 check, /b is not checked, and the phrase cannot claim 2 routes x 2 widths = 4
    expect(countRun(report)).toEqual({ routes: 2, urls: 2, widths: [375, 1440], pageChecks: 1, flowPasses: 0, notChecked: 1 });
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
    expect(countRun(reportWith({ pages: [], findings: [] }))).toEqual({ routes: 0, urls: 0, widths: [], pageChecks: 0, flowPasses: 0, notChecked: 0 });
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
