import type { Report } from './types';

/** The six numbers every surface that sums up a run quotes (D310). A route and a URL are different things: `/p/[id]` is one route and many URLs. */
export interface RunCounts {
  /** distinct `pages[].route` */
  routes: number;
  /** distinct `pages[].url` of kind `page` */
  urls: number;
  /** distinct viewports of kind `page`, ascending */
  widths: number[];
  /** pages of kind `page` that ran: an entry with `skipped: 'time'` is not a check */
  pageChecks: number;
  /** pages of kind `flows` that ran (not `skipped`) */
  flowPasses: number;
  /** distinct routes with an unsuppressed finding of source `page`, or with no page pass that ran */
  notChecked: number;
}

export function countRun(report: Pick<Report, 'pages' | 'findings'>): RunCounts {
  const routes = new Set<string>();
  const urls = new Set<string>();
  const widths = new Set<number>();
  const ranRoutes = new Set<string>();
  let pageChecks = 0;
  let flowPasses = 0;
  for (const p of report.pages) {
    routes.add(p.route);
    if (p.kind === 'flows') {
      if (p.skipped === undefined) flowPasses++;
      continue;
    }
    urls.add(p.url);
    widths.add(p.viewport);
    if (p.skipped === undefined) {
      pageChecks++;
      ranRoutes.add(p.route);
    }
  }
  const notChecked = new Set<string>();
  for (const route of routes) if (!ranRoutes.has(route)) notChecked.add(route);
  for (const f of report.findings) if (f.source === 'page' && f.status !== 'suppressed') notChecked.add(f.route);
  return { routes: routes.size, urls: urls.size, widths: [...widths].sort((a, b) => a - b), pageChecks, flowPasses, notChecked: notChecked.size };
}

/** The severities that make a finding worth fixing soon even when it does not fail the run. */
const SHOULD_FIX_SEVERITIES: ReadonlySet<string> = new Set(['critical', 'high', 'medium']);

/**
 * The "Must fix" and "Should fix" of the summary (v0.3 design 8.8). A suppressed finding counts in neither, whether it gates or
 * not: it is tested first, then `gating`, then the severity, in the order of the report's `levelOf`. A finding that gates is
 * Must fix; one that does not and is critical, high or medium is Should fix.
 */
export function fixCounts(report: Pick<Report, 'findings'>): { mustFix: number; shouldFix: number } {
  let mustFix = 0;
  let shouldFix = 0;
  for (const f of report.findings) {
    if (f.status === 'suppressed') continue;
    if (f.gating) mustFix++;
    else if (SHOULD_FIX_SEVERITIES.has(f.severity)) shouldFix++;
  }
  return { mustFix, shouldFix };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * The one phrase that says what a run covered: `35 routes at 3 screen sizes = 105 checks, plus 2 user journeys`.
 * `= N checks` only when every route was checked at every width; otherwise `, N checks` so the sum is never claimed.
 */
export function countPhrase(counts: RunCounts): string {
  const { routes, urls, widths, pageChecks, flowPasses } = counts;
  const journeys = flowPasses > 0 ? `, plus ${plural(flowPasses, 'user journey')}` : '';
  if (pageChecks === 0 && flowPasses === 0) return '0 routes checked';
  if (pageChecks === 0) return `0 page checks${journeys}`;
  const urlPart = urls > routes ? ` (${urls} URLs)` : '';
  const joiner = pageChecks === Math.max(urls, routes) * widths.length ? ' = ' : ', ';
  return `${plural(routes, 'route')}${urlPart} at ${plural(widths.length, 'screen size')}${joiner}${plural(pageChecks, 'check')}${journeys}`;
}
