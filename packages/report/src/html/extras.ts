/**
 * Data the CLI adds to `renderHtml` that `report.json` does not hold: request counts and sizes, the purpose of a route and
 * the limits a spec sets. The types live here and the computation in `packages/cli` (D14: `report` imports neither `spec`
 * nor `cli`). Every part is optional: a render with none of them draws what the report alone can say.
 */

/** One network call of a page, reduced to what a reader scans. */
export interface NetworkCall {
  method: string;
  /** as `callPath` gives it; at most 120 characters */
  path: string;
  status?: number;
  failure?: string;
  ms?: number;
  transferBytes?: number;
}

/** The request log of one page pass, summarised. */
export interface NetworkPage {
  route: string;
  viewport: number;
  /** relative to the run directory */
  requestLog: string;
  requests: number;
  /** null when no entry of the log has a size */
  transferBytes: number | null;
  /** the whole count; `failed` is capped */
  failedCount: number;
  /** at most 3 */
  failed: NetworkCall[];
  /** at most 3, slowest first */
  slowest: NetworkCall[];
  thirdParty: {
    requests: number;
    transferBytes: number | null;
    /** 0 to 1; null when it cannot be computed */
    share: number | null;
  };
}

export interface NetworkSummary {
  pages: NetworkPage[];
  /** page passes with no usable request log, and why */
  notAnalyzed: Array<{ route: string; viewport: number; reason: string }>;
}

/**
 * What a spec says about its route. `budgets`, `criticality` and `reviewed` have the shapes of `PerfBudgets`, `Criticality`
 * and `SpecReviewed` of the spec package (`SpecFrontmatter`); `report` cannot import `spec`, so they are written out here.
 */
export interface RouteSpecFacts {
  route: string;
  purpose?: string;
  summary?: string;
  criticality?: 'high' | 'normal' | 'low';
  tags?: string[];
  budgets?: { lcpMs?: number; cls?: number; transferKb?: number; requests?: number };
  reviewed?: { at: string; model?: string; harness?: string };
}

/** The performance settings of the config that the report shows: the limits a Network row names are the run's own (Fable F42). */
export interface PerfConfigFacts {
  heavyPageKb: number;
  gateBudgets: boolean;
  /** `perf.slowApiMs`: a call over this many ms is a tip */
  slowApiMs: number;
  /** `perf.slowWarnMs`: a page load or request over this many ms warns */
  slowWarnMs: number;
  /** `perf.slowFailMs`: over this many ms it fails the run */
  slowFailMs: number;
}

export interface ReportExtras {
  network?: NetworkSummary;
  specs?: RouteSpecFacts[];
  perf?: PerfConfigFacts;
}
