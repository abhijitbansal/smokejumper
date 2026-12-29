import type { LighthouseSummary } from '@smokejumper/core';

/** Every threshold and limit of `analyze` (design section 7; a "more than" is a strict `>`; 1 KB is 1,024 bytes). */
export const ANALYZE = {
  topCalls: 10,
  outlier: { mads: 3, minSamples: 5, floors: { transferBytes: 102_400, requests: 10, lcpMs: 300, latencyMs: 200 } },
  compare: { transferPercent: 25, transferBytes: 102_400, lcpPercent: 30, lcpMs: 300 },
  endpointSpreadTop: 10,
  /** what one page load shows by itself (`patterns.ts`) */
  patterns: {
    /** a wait for a body after its headers that a person notices */
    slowBodyMs: 300,
    /** a larger body takes this long on a slow link: that is its size, which other flags judge */
    slowBodyMaxBytes: 102_400,
    /** a file or two without a header cost little; a build that names its files by hash and sets none has many */
    hashedFiles: 5,
    /** the web vitals count a first byte after 800 ms as not good, and after 1,800 ms as poor */
    serverWaitMs: 800,
    serverWaitPoorMs: 1800,
    /** fewer requests say nothing of a whole load */
    serverSampleRequests: 5,
  },
} as const;

/** Something one page load shows by itself; a page has at most one of each kind. */
export type PagePattern =
  /** `self`: the address answered with a redirect to itself */
  | { kind: 'redirect'; hops: number; self: boolean }
  /** the most repeated address, and how many others were asked more than once */
  | { kind: 'repeated-data'; endpoint: string; times: number; others: number }
  | { kind: 'slow-body'; endpoint: string; ms: number; bytes: number; others: number }
  | { kind: 'uncached-files'; files: number; example: string }
  | { kind: 'failed-images'; count: number; reasons: [string, number][]; example: string }
  /** `requests`: the wait is the median of that many calls, and not of the document alone */
  | { kind: 'slow-server'; ms: number; lcpMs: number | null; requests?: number };

/** One network call, reduced to what a reader needs; keys without a value are absent. Headers: the three P4 keeps and no other. */
export interface CallRef {
  method: string;
  /** see `callPath`: `pathname + search` on the page's origin, `host + pathname + search` on another */
  path: string;
  resourceType: string;
  status?: number;
  failure?: string;
  ms?: number;
  transferBytes?: number;
  contentType?: string;
  contentEncoding?: string;
  cacheControl?: string;
  fromCache?: boolean;
  /** the request for a page that did not load, stopped by the browser: it counts as failed (D407) */
  pageDidNotLoad?: true;
}

export interface StatusMix {
  '2xx': number;
  '3xx': number;
  '4xx': number;
  '5xx': number;
  failed: number;
  /** stopped by the browser with no status of 400 or more: not a failure (D407) */
  cancelled: number;
  other: number;
}

export interface PageStats {
  /** the base name of the request log without `.json`, such as `pricing@1440` */
  key: string;
  route: string;
  url: string;
  /** pathname + search of `url` */
  path: string;
  viewport: number;
  specId?: string;
  /** '' when the report's name for the log is not one the tool writes (`unusableName`): the pack then names no log */
  requestLog: string;
  screenshot?: string;
  screenshotFull?: string;
  /** no document came: its numbers are those of a failed load, and are compared with nothing */
  didNotLoad?: true;
  /** a file of the page has a name the tool does not write: it is not named here or in the pack */
  unusableName?: true;
  requests: number;
  /** the sum over the entries that have a size; null when none has one */
  transferBytes: number | null;
  unsizedRequests: number;
  thirdParty: {
    requests: number;
    transferBytes: number | null;
    /** 0 to 1 of transferBytes, 4 decimals; null when transferBytes is null or 0 */
    share: number | null;
    hosts: Array<{ host: string; requests: number; transferBytes: number }>;
  };
  statusMix: StatusMix;
  failedCount: number;
  failed: CallRef[];
  cancelledCount: number;
  cancelled: CallRef[];
  slowest: CallRef[];
  largest: CallRef[];
  duplicates: Array<{ method: string; path: string; count: number }>;
  nearDuplicates: Array<{
    method: string;
    /** without the query */
    path: string;
    count: number;
    queries: number;
  }>;
  endpoints: Array<{
    /** `METHOD path-without-query` of a fetch or xhr call */
    endpoint: string;
    calls: number;
    /** the slowest one, without the time to open a connection */
    maxMs: number | null;
  }>;
  vitals: { lcpMs: number | null; cls: number | null; inpMs: number | null; ttfbMs: number | null };
  /** perf findings on this route and width, not suppressed, by `details.ruleId` */
  perfAudits: Record<string, number>;
  /** absent when the load shows none */
  patterns?: PagePattern[];
  lighthouse?: LighthouseSummary['scores'] & { formFactor: LighthouseSummary['formFactor'] };
}

/** One page whose value lies more than 3 MADs above the median of its pool, and more than the metric's floor. */
export interface Outlier {
  metric: 'transfer' | 'requests' | 'lcp' | 'latency';
  /** PageStats.key */
  page: string;
  route: string;
  viewport: number;
  value: number;
  median: number;
  mad: number;
  samples: number;
  /** always `high`: a value below the median costs a visitor nothing. `stats.json` has had the key from the start */
  direction: 'high';
  /** latency only */
  endpoint?: string;
}

/** One endpoint that is much slower on one route than on another. */
export interface EndpointSpread {
  endpoint: string;
  routes: number;
  minMs: number;
  maxMs: number;
  spreadMs: number;
  fastestRoute: string;
  slowestRoute: string;
}

export interface NumberDelta {
  current: number;
  previous: number;
  delta: number;
}

export type CompareFlag = 'regression-transfer' | 'regression-lcp' | 'endpoint-new' | 'endpoint-gone' | 'status-mix';

/** One page seen in both runs. */
export interface PageDelta {
  /** the key of the current run's page */
  page: string;
  route: string;
  path: string;
  viewport: number;
  requests: NumberDelta;
  transferBytes: NumberDelta | null;
  lcpMs: NumberDelta | null;
  /** endpoints of the site itself that only one of the two runs called, told apart by `comparableEndpoint` */
  endpointsNew: string[];
  endpointsGone: string[];
  /** the same for other sites: one flag says them all, over the whole run */
  otherSiteNew: string[];
  otherSiteGone: string[];
  statusMix: { current: StatusMix; previous: StatusMix };
  /** the rules that fired, in the order of CompareFlag */
  flags: CompareFlag[];
}

export type CompareHow = 'flag' | 'group' | 'command-and-base-url';

export interface CompareResult {
  run: { id: string; ref: string | null; command: string; baseURL: string; startedAt: string };
  how: CompareHow;
  pages: PageDelta[];
  /** `<path>@<viewport>` */
  onlyInCurrent: string[];
  onlyInCompare: string[];
  /** pages of both runs that did not load in one of them; absent when there is none */
  notLoaded?: string[];
}

export type FlagKind = 'outlier-transfer' | 'outlier-requests' | 'outlier-lcp' | 'outlier-latency' | CompareFlag | PagePattern['kind'];

export interface Flag {
  /** `F1`, `F2`, ... in list order */
  id: string;
  kind: FlagKind;
  route: string;
  viewport: number;
  /** PageStats.key */
  page: string;
  endpoint?: string;
  /** an `endpoint-new` or `endpoint-gone` flag about requests to other sites: one for the whole run, on its first such page */
  thirdParty?: true;
  message: string;
}

/** The shape of `stats.json`. */
export interface AnalysisStats {
  schemaVersion: 1;
  run: { id: string; name: string | null; ref: string | null; command: string; baseURL: string; startedAt: string };
  thresholds: typeof ANALYZE;
  pages: PageStats[];
  notAnalyzed: Array<{ route: string; viewport: number; reason: string }>;
  outliers: Outlier[];
  endpointSpread: EndpointSpread[];
  compare: CompareResult | null;
  /** why there is no compare run; absent when there is one */
  compareNote?: string;
  flags: Flag[];
}
