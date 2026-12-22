import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import type { NetworkPage, ReportExtras } from '../src/html/extras';
import { finding, report, tab } from './helpers';

export const performanceOf = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'performance');

/** The pages of the default report with a page load time: the run measured how fast its pages load (the default pages have none, as a 0.2 report). */
export const loaded = (): Partial<Report> => ({ pages: report().pages.map((p) => ({ ...p, metrics: { ...p.metrics, loadMs: 800 } })) });

/** One panel of a tab: from its `<section>` to the end of that section. */
export function panelOf(html: string, title: string): string {
  const start = html.indexOf(`<section aria-labelledby="h-${title.toLowerCase().replace(/\W+/g, '-')}">`);
  if (start === -1) throw new Error(`no panel "${title}"`);
  return html.slice(start, html.indexOf('</section>', start));
}

/** The rows of the first table body of a panel. */
export function rowsOf(html: string): string[] {
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? '';
  return body.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
}

/** The markup inside each cell of a row, `th` and `td` alike. */
export const cellsOf = (row: string): string[] => [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) => m[1] as string);

export const auditsOf = (r: Report, extras?: ReportExtras): string => panelOf(performanceOf(r, extras), 'Audits (advisory)');

export const budgetsOf = (r: Report, extras?: ReportExtras): string => panelOf(performanceOf(r, extras), 'Budgets');

export const vitalsOf = (r: Report, extras?: ReportExtras): string => panelOf(performanceOf(r, extras), COPY.performance.vitalsTitle);

/** A `source: 'perf'` finding; `unit` is the unit of `actual` and `threshold`. Its id is made from what tells two of them apart. */
export function perfFinding(ruleId: string, actual: number, threshold: number, unit: string, over: Partial<Finding> = {}): Finding {
  const id = `${ruleId}-${actual}-${over.route ?? 'r'}`.replace(/\W+/g, '_');
  return finding({ id, fingerprint: id.padEnd(64, '0'), source: 'perf', gating: false, severity: 'low', message: `${ruleId} ${actual} of ${threshold}`, details: { ruleId, actual, threshold, unit }, ...over });
}

export const advice = (ruleId: string, over: Partial<Finding> = {}): Finding => perfFinding(ruleId, 614_400, 307_200, 'bytes', over);

export function pass(route: string, viewport: number, metrics: PageResult['metrics'], over: Partial<PageResult> = {}): PageResult {
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics, ...over };
}

export const withPages = (pages: PageResult[], findings: Finding[] = []): Report => report(findings, { pages });

export const networkPage = (route: string, viewport: number, over: Partial<NetworkPage> = {}): NetworkPage => ({
  route, viewport, requestLog: `requests/x@${viewport}.json`, requests: 31, transferBytes: 1_153_434, failedCount: 0, failed: [], slowest: [],
  thirdParty: { requests: 0, transferBytes: 0, share: 0 }, ...over,
});

export const BASE_URL = 'http://localhost:3100';

export const times = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

/** An advisory `large-js` tip; `i` makes its id, so a run of them has no two alike. */
export const perfTip = (over: Partial<Finding> = {}, i = 0): Finding => perfFinding('large-js', 614_400, 307_200, 'bytes', { id: `tip${i}`, fingerprint: `tip${i}`.padEnd(64, '0'), ...over });

export interface SlowOver {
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

export const SLOW_LIMIT_MS = { warn: 5000, fail: 10_000 } as const;

export const SLOW_ACTUAL_MS = { warn: 6200, fail: 12_400 } as const;

/** A `slow-load` or `slow-request` finding in the form the perf check writes it (`packages/checks/src/perf-audits.ts`): the band, the time and the limit in ms, the page's URL on the finding, the request's URL in `details.url`. */
export function slow(rule: 'slow-load' | 'slow-request', band: 'warn' | 'fail', over: SlowOver = {}): Finding {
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

export const GATE_LINE = 'Budgets gate the approved specs (perf.gateBudgets is on); the budgets of a draft spec never gate.';

export const ADVISORY_LINE = 'Budgets are advisory (perf.gateBudgets is off).';

export const DEV_SERVER_LINE = 'Budgets do not gate a --dev-server run.';

/** The verdict block of the tab: from its element to the end of its `<div>`. */
export function verdictBlock(html: string): string {
  const found = /<div data-part="perf-verdict"[^>]*>[\s\S]*?<\/div>/.exec(html);
  if (found === null) throw new Error('no perf-verdict in the tab');
  return found[0];
}

export const performanceTab = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'performance');

/** The start of the sentence that says nothing went over the fail limit, whatever limit it names. */
export const NOTHING_OVER = 'No page or request went over the fail limit';

/** The table of the routes with a measure that is not good (the one with the caption that counts them), or '' when there is none. */
export const problemTable = (html: string): string => /<table class="m vtable"><caption>[\s\S]*?<\/table>/.exec(html)?.[0] ?? '';
