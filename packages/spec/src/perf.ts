/** The performance audits of the `perf` check; each one is a rule id in findings and in `checks.perf.ignore`. */
export const PERF_AUDITS = [
  'oversized-image',
  'uncompressed-text',
  'no-cache-static',
  'large-js',
  'heavy-page',
  'slow-api',
  'render-blocking',
  'lazy-offscreen',
  'unused-js',
  'slow-load',
  'slow-request',
] as const;
export type PerfAuditId = (typeof PERF_AUDITS)[number];

/** The rules a `perf.budgets` entry can raise; they gate only under `perf.gateBudgets: true`. */
export const PERF_BUDGET_RULES = ['budget-lcp', 'budget-cls', 'budget-transfer', 'budget-requests'] as const;
export type PerfRuleId = PerfAuditId | (typeof PERF_BUDGET_RULES)[number];

/** Every rule id: the eleven audits, then the four budget rules. */
export const PERF_RULES: readonly PerfRuleId[] = [...PERF_AUDITS, ...PERF_BUDGET_RULES];

/** Skipped with `--dev-server`: these measure the build, and a dev server serves unminified, uncompressed, uncached files. */
export const DEV_SERVER_SKIPPED: readonly PerfAuditId[] = [
  'uncompressed-text',
  'no-cache-static',
  'large-js',
  'unused-js',
  'render-blocking',
  'heavy-page',
];

/** Config `perf.*`: the thresholds of the audits. 1 KB is 1,024 bytes. */
export interface PerfThresholds {
  /**
   * An image whose natural pixels (width times height) are more than this many times the pixels it is shown at
   * (rendered area times the device pixel ratio squared). An area ratio, not a width ratio: with width and height in proportion, 4 is 2 times wider and taller. The comparison is strict, so an image at exactly the ratio is not flagged.
   */
  oversizedImageRatio: number;
  oversizedImageMinKb: number;
  uncompressedTextMinKb: number;
  largeJsKb: number;
  heavyPageKb: number;
  slowApiMs: number;
  /** A blocking stylesheet counts only above this size; a blocking script always counts. */
  renderBlockingCssKb: number;
  lazyImageMinKb: number;
  unusedJsPercent: number;
  /** The unused bytes, not the file size, must exceed this. */
  unusedJsMinKb: number;
  /** `slow-load` and `slow-request` warn at this many ms (a time to load or a request duration); must be less than `slowFailMs`. */
  slowWarnMs: number;
  /** `slow-load` and `slow-request` gate at this many ms; must be greater than `slowWarnMs`. */
  slowFailMs: number;
}

export const DEFAULT_PERF: PerfThresholds = {
  oversizedImageRatio: 4,
  oversizedImageMinKb: 50,
  uncompressedTextMinKb: 10,
  largeJsKb: 300,
  heavyPageKb: 3072,
  slowApiMs: 1000,
  renderBlockingCssKb: 20,
  lazyImageMinKb: 10,
  unusedJsPercent: 60,
  unusedJsMinKb: 250,
  slowWarnMs: 5000,
  slowFailMs: 10000,
};

/** A spec's `budgets` key: a limit per route. Each is checked as "strictly greater than"; a key left out is not checked. */
export interface PerfBudgets {
  /** Largest Contentful Paint, in ms; above 0. */
  lcpMs?: number;
  /** Cumulative Layout Shift; at least 0. */
  cls?: number;
  /** Transferred bytes of the page, in KB (1 KB is 1,024 bytes); above 0. */
  transferKb?: number;
  /** Number of requests of the page; an integer of at least 1. */
  requests?: number;
}
/** The keys of `budgets`, in the order errors list them. */
export const BUDGET_KEYS = ['lcpMs', 'cls', 'transferKb', 'requests'] as const;

/** The names of `PerfThresholds`, in declaration order (the order config errors list them). */
export const PERF_THRESHOLD_KEYS = Object.keys(DEFAULT_PERF) as Array<keyof PerfThresholds>;
