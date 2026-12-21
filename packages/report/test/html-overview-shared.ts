import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { buildCtx } from '../src/html/context';
import type { NetworkPage, ReportExtras } from '../src/html/extras';
import { runSetup } from '../src/html/run-setup';
import { dataValues, finding, report, tab } from './helpers';

export const ctxOf = (r: Report, extras: ReportExtras = {}) => buildCtx(r, extras);

/** "How this run was set up" without its printed copy, so a row is counted once. */
export const foldOf = (ctx: ReturnType<typeof ctxOf>): string => runSetup(ctx).split('<div class="rs-print"')[0]!;

export const overviewOf = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'overview');

export function pass(route: string, viewport: number, metrics: PageResult['metrics'], over: Partial<PageResult> = {}): PageResult {
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics, ...over };
}

export const vitals = (lcpMs: number | null, cls: number | null = 0): PageResult['metrics'] => ({ lcpMs, cls, inpMs: null, ttfbMs: 5 });

export const withPages = (pages: PageResult[], findings: Finding[] = []): Report => report(findings, { pages });

export const networkPage = (route: string, viewport: number, over: Partial<NetworkPage> = {}): NetworkPage => ({
  route, viewport, requestLog: `requests/x@${viewport}.json`, requests: 31, transferBytes: 1_153_434, failedCount: 0, failed: [], slowest: [],
  thirdParty: { requests: 0, transferBytes: 0, share: 0 }, ...over,
});

export const perfFinding = (over: Partial<Finding>): Finding => finding({ source: 'perf', gating: false, severity: 'low', ...over });

export const exitWith = (base: Report, exitCode: 0 | 1 | 2 | 3, over: Partial<Report['summary']> = {}): Report => ({ ...base, summary: { ...base.summary, exitCode, ...over } });

// ---- the Overview of 0.3: one block per question, in a fixed order (Task 10) ----
// The 0.2 panels (gating results, borderline line, legend, page metrics, run totals) and their tests are superseded by D320.

export const baseRun = report().run;

export const T = '2026-12-03T12:00:00.000Z';

export const summaryOf = (): Report['summary'] => report([]).summary;

export const times = <V,>(n: number, make: (i: number) => V): V[] => Array.from({ length: n }, (_, i) => make(i));

export const mustFix = (over: Partial<Finding> = {}): Finding => finding({ gating: true, ...over });

export const slow = (ruleId: 'slow-load' | 'slow-request', band: 'warn' | 'fail', over: Partial<Finding> = {}): Finding =>
  finding({
    id: `slow-${ruleId}-${band}`, source: 'perf', gating: band === 'fail', severity: band === 'fail' ? 'high' : 'medium', message: 'a slow thing',
    details: { ruleId, band, actual: band === 'fail' ? 12_400 : 6_200, threshold: band === 'fail' ? 10_000 : 5_000, unit: 'ms' }, ...over,
  });

export const secretFinding = (over: Partial<Finding> = {}): Finding =>
  finding({ id: 'secret1', source: 'security', gating: false, severity: 'critical', route: '/security', details: { ruleId: 'secret-in-page' }, ...over });

export const pageFinding = (kind: string | undefined, over: Partial<Finding> = {}): Finding =>
  finding({ source: 'page', gating: true, ...(kind === undefined ? {} : { details: { kind } }), ...over });

/** One page pass per load time, each on a route of its own. */
export const loaded = (loadTimes: number[]): PageResult[] => loadTimes.map((loadMs, i) => pass(`/p${i}`, 375, { lcpMs: 100, loadMs }));

export const partsOf = (html: string): string[] => dataValues(html, 'part');

/** What follows `data-part="<name>"` up to the next `data-part` of the same page, so one part can be read alone. */
export const partOf = (html: string, name: string): string => {
  const start = html.indexOf(`data-part="${name}"`);
  if (start === -1) throw new Error(`no part "${name}"`);
  return html.slice(start);
};
