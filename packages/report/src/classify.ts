import type { Finding, Report } from '@smokejumper/core';

/** How urgent a finding is, in the order the page shows them. */
export const LEVELS = ['must', 'should', 'look', 'ignored'] as const;
export type Level = (typeof LEVELS)[number];

/** What a finding is about, in the order the page groups them. */
export const CATEGORIES = ['a11y', 'layout', 'errors', 'network', 'links', 'performance', 'security', 'unchecked'] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * suppressed -> ignored; gating -> must; critical, high, medium -> should; low, info -> look.
 * The order is the one `fixCounts` of `core` tests in, so the terminal's box and the page count the same findings.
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
  page: 'unchecked',
};

export function categoryOf(f: Pick<Finding, 'source'>): Category {
  return CATEGORY_OF_SOURCE[f.source];
}

const SECRET_RULES: ReadonlySet<unknown> = new Set(['secret-in-page', 'secret-in-url']);

/** A key or token a visitor could read: the security rules `secret-in-page` and `secret-in-url`, unless suppressed. */
export function isSecretLeak(f: Finding): boolean {
  return f.source === 'security' && f.status !== 'suppressed' && SECRET_RULES.has(f.details?.ruleId);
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
