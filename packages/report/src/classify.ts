import type { Finding, Report } from '@smokejumper/core';
import type { RouteSpecFacts } from './html/extras';

/** How urgent a finding is, in the order the page shows them. */
export const LEVELS = ['must', 'should', 'look', 'ignored'] as const;
export type Level = (typeof LEVELS)[number];

/** What a finding is about, in the order the page groups them. */
export const CATEGORIES = ['a11y', 'layout', 'content', 'errors', 'network', 'links', 'performance', 'security', 'unchecked'] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * suppressed -> ignored; gating -> must; critical, high, medium -> should; low, info -> look.
 * The order is the one `fixCounts` of `core` tests in. The header, the tab labels and the terminal's box count cards (a defect on 20 routes
 * is one); a list of findings says that it counts findings.
 */
export function levelOf(f: Pick<Finding, 'gating' | 'severity' | 'status'>): Level {
  if (f.status === 'suppressed') return 'ignored';
  if (f.gating) return 'must';
  return f.severity === 'critical' || f.severity === 'high' || f.severity === 'medium' ? 'should' : 'look';
}

/** A `Record`, so a new finding source does not compile until it has a category. */
const CATEGORY_OF_SOURCE: Record<Finding['source'], Category> = {
  overflow: 'layout',
  console: 'errors',
  flow: 'errors',
  'failed-requests': 'network',
  'duplicate-requests': 'network',
  a11y: 'a11y',
  'broken-links': 'links',
  vitals: 'performance',
  perf: 'performance',
  security: 'security',
  layout: 'layout',
  content: 'content',
  'page-basics': 'content',
  'outside-links': 'links',
  keyboard: 'a11y',
  page: 'unchecked',
};

export function categoryOf(f: Pick<Finding, 'source'>): Category {
  return CATEGORY_OF_SOURCE[f.source];
}

const SECRET_RULES: ReadonlySet<unknown> = new Set(['secret-in-page', 'secret-in-url']);

/**
 * A Google API key in a page: a browser key is meant to be there, restricted to the site, so it is something to check and
 * no leak (D456).
 */
export function isBrowserKey(f: Finding): boolean {
  return f.source === 'security' && f.details?.ruleId === 'secret-in-page' && f.details.kind === 'google-api-key';
}

/** A key or token a visitor could read: the security rules `secret-in-page` and `secret-in-url`, unless suppressed or a browser key. */
export function isSecretLeak(f: Finding): boolean {
  return f.source === 'security' && f.status !== 'suppressed' && SECRET_RULES.has(f.details?.ruleId) && !isBrowserKey(f);
}

/** The kinds of a `page` finding (D306); the page says each in its own words. */
export const PAGE_KINDS = ['unreachable', 'redirected-offsite', 'redirected-to-login', 'redirected-elsewhere', 'wrong-redirect'] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

/** How a 0.2 `page` finding starts, which is the only place its kind is written (`landing.ts`, `page-pass.ts`). */
const PAGE_MESSAGE_KINDS: ReadonlyArray<readonly [prefix: string, kind: PageKind]> = [
  ['Page did not load', 'unreachable'],
  ['Page was redirected to another origin', 'redirected-offsite'],
  ['Page was redirected to the login page', 'redirected-to-login'],
  ['Page was redirected to another path', 'redirected-elsewhere'],
  ['Page did not redirect as the spec expects', 'wrong-redirect'],
];

/**
 * What kept a page from being checked: `details.kind` when it names a kind, else (a report written before 0.3 has none) the start of
 * the message. A finding of another check, or a page message that matches no kind, has none.
 */
export function pageKindOf(f: Pick<Finding, 'source' | 'message' | 'details'>): PageKind | undefined {
  if (f.source !== 'page') return undefined;
  const stored = f.details?.kind;
  const named = PAGE_KINDS.find((kind) => kind === stored);
  if (named !== undefined) return named;
  return PAGE_MESSAGE_KINDS.find(([prefix]) => f.message.startsWith(prefix))?.[1];
}

export type Criticality = 'high' | 'normal' | 'low';

/** How much a break on `route` matters, from the spec facts of the run; `normal` for a route with no fact or no `criticality`. */
export function criticalityOf(route: string, specs: readonly RouteSpecFacts[] | undefined): Criticality {
  return specs?.find((s) => s.route === route)?.criticality ?? 'normal';
}

/** A spec the AI last changed more than this many calendar days before the run is "stale" (advisory; D336). */
export const REVIEWED_STALE_DAYS = 90;
const MS_PER_DAY = 86_400_000;
const DAY_TEXT = /^(\d{4})-(\d{2})-(\d{2})/;

/** The UTC day number of a `YYYY-MM-DD...` text, or null for a text that is not a day (`2026-13-45` is not). */
function dayNumber(text: string): number | null {
  const m = DAY_TEXT.exec(text);
  if (m === null) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? ms / MS_PER_DAY : null;
}

/** The calendar days (UTC) from `at` to the day the run started: negative for a date after the run; null when either text is not a day. The number `reviewedState` compares with `REVIEWED_STALE_DAYS`. */
export function daysBeforeRun(at: string | undefined, runStartedAt: string): number | null {
  const reviewed = at === undefined ? null : dayNumber(at);
  const started = dayNumber(runStartedAt);
  return reviewed === null || started === null ? null : started - reviewed;
}

export type ReviewedState = 'fresh' | 'stale' | 'never';

/**
 * `at` is the day the AI last changed a spec (`reviewed.at`). `stale`: more than `REVIEWED_STALE_DAYS` calendar days (UTC) before
 * the day the run started; `fresh`: otherwise, a later day too; `never`: no date, or a text that is not a day. It reads the run's
 * start from the report and never a clock, so the page is the same bytes on any day. A run start that is no date proves nothing stale.
 */
export function reviewedState(at: string | undefined, runStartedAt: string): ReviewedState {
  const reviewed = at === undefined ? null : dayNumber(at);
  if (reviewed === null) return 'never';
  const started = dayNumber(runStartedAt);
  return started !== null && started - reviewed > REVIEWED_STALE_DAYS ? 'stale' : 'fresh';
}

export type ReviewState = 'ran' | 'ran-empty' | 'judge-only' | 'not-run' | 'not-recorded';

/**
 * `review.kind` judge-only -> judge-only; a review (kind pages, or a 0.2 review with no kind) -> ran or ran-empty by its
 * findings; no review and a `reviewStatus` -> not-run; neither -> not-recorded.
 */
export function reviewState(report: Report): ReviewState {
  const { review } = report;
  if (review !== undefined) {
    if (review.kind === 'judge-only') return 'judge-only';
    return review.findings.length > 0 ? 'ran' : 'ran-empty';
  }
  return report.reviewStatus !== undefined ? 'not-run' : 'not-recorded';
}

export type AnalysisState = 'analysed' | 'flagged-not-asked' | 'nothing-odd' | 'not-computed';

/** A stored analysis -> analysed; else `analysisStats.flags` above 0 -> flagged-not-asked; 0 -> nothing-odd; no stats -> not-computed. */
export function analysisState(report: Report): AnalysisState {
  if (report.analysis !== undefined) return 'analysed';
  const stats = report.analysisStats;
  if (stats === undefined) return 'not-computed';
  return stats.flags > 0 ? 'flagged-not-asked' : 'nothing-odd';
}
