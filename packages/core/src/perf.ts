import type { PerfBudgets, PerfRuleId, PerfThresholds } from '@smokejumper/spec';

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
  /** `slow-load` and `slow-request`: which limit was passed. The band is part of the finding's target. */
  band?: 'warn' | 'fail';
  /** `slow-request`: the request had not finished when the page pass ended, and `actual` is how long it had been open. */
  pending?: true;
  /** `slow-load` over the fail limit: the time of the second load, in ms (`actual` is the first). Absent when there was none. */
  secondMs?: number;
  devServer: boolean;
}

/** One Lighthouse run of one route (opt-in, `--lighthouse`): advisory, never gating. P5 reads `pages[].lighthouse`. */
export interface LighthouseSummary {
  formFactor: 'mobile' | 'desktop';
  /** 0 to 1, null when Lighthouse gave none */
  scores: { performance: number | null; accessibility: number | null; bestPractices: number | null; seo: number | null };
  /** at most 5, largest saving first */
  opportunities: Array<{ id: string; title: string; savingsMs: number }>;
  /** `lighthouse/<key>.json`, relative to the run directory */
  report: string;
}

/** What the page pass hands the `perf` check besides the request log. */
export interface PerfContext {
  thresholds: PerfThresholds;
  /** this pass is at the widest viewport of its page (only the JavaScript coverage of `unused-js` runs only there; the other audits and the budgets run at every viewport) */
  widest: boolean;
  /** The `budgets` of the spec that covers this page; absent when no spec does or the spec sets none. */
  budgets?: PerfBudgets;
  /** Config `perf.gateBudgets`: a budget finding gates (still never on a dev server, and `buildReport` never gates a draft spec's). Absent means false. */
  gateBudgets?: boolean;
  /** Config `perf.longRequests`: pathname globs of requests that are meant to be long. Absent means none. */
  longRequests?: readonly string[];
  /** When the run's time is up (epoch ms): a slow page is not loaded a second time after it. */
  deadline?: number;
  /** Whether the site has stopped the run by refusing it (D451), asked when a second load would be made. Absent means not. */
  stopped?: () => boolean;
}
