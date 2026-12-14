import type { PerfRuleId, PerfThresholds } from '@smokejumper/spec';

/** The `details` of a finding with `source: 'perf'`: what P5 reads to count audits (grouped by `ruleId`). */
export interface PerfFindingDetails {
  ruleId: PerfRuleId;
  /** the measured value, in `unit` */
  actual: number;
  /** the threshold or budget it went over, in `unit` */
  threshold: number;
  unit: 'bytes' | 'ms' | 'ratio' | 'percent' | 'px' | 'count' | 'score';
  /** the resource, redacted; absent for a page-level rule */
  url?: string;
  devServer: boolean;
}

/** What the page pass hands the `perf` check besides the request log. */
export interface PerfContext {
  thresholds: PerfThresholds;
  /** this pass is at the widest viewport of its page (audits and budgets that measure the page once run only there) */
  widest: boolean;
}
