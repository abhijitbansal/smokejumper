import { REFUSED } from './pass-warnings';
import type { Report } from './types';

/** The six numbers every surface that sums up a run quotes (D310). A route and a URL are different things: `/p/[id]` is one route and many URLs. */
export interface RunCounts {
  /** distinct `pages[].route` */
  routes: number;
  /** distinct `pages[].url` of kind `page` */
  urls: number;
  /** distinct viewports of kind `page`, ascending */
  widths: number[];
  /** pages of kind `page` that ran: an entry with `skipped: 'time'`, or a refused page, is not a check */
  pageChecks: number;
  /** the flows of `flows[]` by how they ended (D440): each flow once, not the pass that ran the flows of a page */
  journeys: JourneyCounts;
  /** distinct routes with an unsuppressed finding of source `page`, or with no page pass that ran and none that redirected as expected */
  notChecked: number;
  /** distinct routes with a page pass that redirected as its spec expects, and none that was checked (D571) */
  redirected: number;
  /** how many of `pageChecks` ran in dark mode (D572); absent when none did */
  darkChecks?: number;
}

/** `passed` holds the healed flows, `failed` the ones that never ran because their page did not load, `skipped` those left out for the budget or the want of a model. */
export interface JourneyCounts {
  passed: number;
  failed: number;
  skipped: number;
}

/**
 * The status a journey or a step is shown with. One stopped by a name that several elements have keeps
 * `skipped-no-model` in the report and is shown as `skipped-ambiguous`: a model is not what it lacks (D6xx).
 */
export function shownStatus(of: { status: string; cause?: string; steps?: ReadonlyArray<{ cause?: string }> }): string {
  const ambiguous = of.cause === 'ambiguous' || of.steps?.some((step) => step.cause === 'ambiguous') === true;
  return of.status === 'skipped-no-model' && ambiguous ? 'skipped-ambiguous' : of.status;
}

const JOURNEY_KINDS = ['passed', 'skipped', 'failed'] as const;
const KIND_OF: Record<Report['flows'][number]['status'], (typeof JOURNEY_KINDS)[number]> = {
  passed: 'passed',
  healed: 'passed',
  failed: 'failed',
  error: 'failed',
  'skipped-budget': 'skipped',
  'skipped-no-model': 'skipped',
};

/** A flow that is listed more than once (one per width) counts once, by its worst end. */
function journeysOf(flows: Report['flows']): JourneyCounts {
  const ended = new Map<string, number>();
  for (const f of flows) {
    const key = JSON.stringify([f.specId, f.flowId]);
    ended.set(key, Math.max(ended.get(key) ?? 0, JOURNEY_KINDS.indexOf(KIND_OF[f.status])));
  }
  const counts: JourneyCounts = { passed: 0, failed: 0, skipped: 0 };
  for (const rank of ended.values()) counts[JOURNEY_KINDS[rank] as keyof JourneyCounts]++;
  return counts;
}

/**
 * `summary.judgments` of a report that a review was attached to (D440): the verdicts of the run, with those of the review
 * in place of the run's for the same invariant of a spec, and added for the others.
 */
export function judgmentSummary(
  run: ReadonlyArray<Pick<Report['judgments'][number], 'specId' | 'invariant' | 'verdict'>>,
  review: ReadonlyArray<Pick<Report['judgments'][number], 'specId' | 'invariant' | 'verdict'>>,
): Report['summary']['judgments'] {
  const key = (j: (typeof run)[number]): string => JSON.stringify([j.specId, j.invariant]);
  const answered = new Set(review.map(key));
  const verdicts = [...run.filter((j) => !answered.has(key(j))), ...review];
  const count = (verdict: Report['judgments'][number]['verdict']): number => verdicts.filter((j) => j.verdict === verdict).length;
  return { pass: count('pass'), fail: count('fail'), unsure: count('unsure'), skipped: count('skipped-budget') };
}

/** A page the site refused was loaded and not checked (D451). */
export const wasRefused = (p: Pick<Report['pages'][number], 'incomplete'>): boolean => p.incomplete?.includes(REFUSED) === true;
/** A page that its spec expects to redirect did, so nothing on it was checked (D571). */
export const redirectedAsExpected = (p: Pick<Report['pages'][number], 'redirect'>): boolean => p.redirect?.expected === true;
/** Whether the checks of a page pass ran: it was not skipped for time, not refused and not an expected redirect. */
export const ranChecks = (p: Pick<Report['pages'][number], 'skipped' | 'incomplete' | 'redirect'>): boolean =>
  p.skipped === undefined && !wasRefused(p) && !redirectedAsExpected(p);

export function countRun(report: Pick<Report, 'pages' | 'findings' | 'flows'>): RunCounts {
  const routes = new Set<string>();
  const urls = new Set<string>();
  const widths = new Set<number>();
  const ranRoutes = new Set<string>();
  const sentOn = new Set<string>();
  let pageChecks = 0;
  let darkChecks = 0;
  for (const p of report.pages) {
    routes.add(p.route);
    if (p.kind === 'flows') continue;
    urls.add(p.url);
    widths.add(p.viewport);
    if (redirectedAsExpected(p)) sentOn.add(p.route);
    if (ranChecks(p)) {
      pageChecks++;
      if (p.colorScheme !== undefined) darkChecks++;
      ranRoutes.add(p.route);
    }
  }
  const notChecked = new Set<string>();
  for (const route of routes) if (!ranRoutes.has(route) && !sentOn.has(route)) notChecked.add(route);
  for (const f of report.findings) if (f.source === 'page' && f.status !== 'suppressed') notChecked.add(f.route);
  const redirected = [...sentOn].filter((route) => !ranRoutes.has(route) && !notChecked.has(route)).length;
  return { routes: routes.size, urls: urls.size, widths: [...widths].sort((a, b) => a - b), pageChecks, journeys: journeysOf(report.flows), notChecked: notChecked.size, redirected, ...(darkChecks > 0 ? { darkChecks } : {}) };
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
 * The one phrase that says what a run covered: `35 routes at 3 screen sizes = 105 checks, plus 8 user journeys (6 passed, 2 failed)`.
 * `= N checks` only when every route was checked at every width; otherwise `, N checks` so the sum is never claimed.
 */
export function countPhrase(counts: RunCounts): string {
  const { routes, urls, widths, pageChecks } = counts;
  const { passed, failed, skipped } = counts.journeys;
  const flows = passed + failed + skipped;
  const ends = Object.entries({ passed, failed, skipped })
    .filter(([, n]) => n > 0)
    .map(([end, n]) => `${n} ${end}`);
  const journeys = flows > 0 ? `, plus ${plural(flows, 'user journey')} (${ends.join(', ')})` : '';
  const sentOn = counts.redirected > 0 ? `; ${plural(counts.redirected, 'route')} ${counts.redirected === 1 ? 'redirects' : 'redirect'} as expected` : '';
  if (pageChecks === 0 && flows === 0 && sentOn === '') return '0 routes checked';
  if (pageChecks === 0) return `0 page checks${journeys}${sentOn}`;
  const urlPart = urls > routes ? ` (${urls} URLs)` : '';
  const joiner = pageChecks === Math.max(urls, routes) * widths.length ? ' = ' : ', ';
  const dark = counts.darkChecks === undefined ? '' : ` (${counts.darkChecks} in dark)`;
  return `${plural(routes, 'route')}${urlPart} at ${plural(widths.length, 'screen size')}${joiner}${plural(pageChecks, 'check')}${dark}${journeys}${sentOn}`;
}
