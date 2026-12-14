import type { LighthouseSummary } from '@smokejumper/core';

/** Every threshold and limit of `analyze` (design section 7; a "more than" is a strict `>`; 1 KB is 1,024 bytes). */
export const ANALYZE = {
  topCalls: 10,
  outlier: { mads: 3, minSamples: 5, floors: { transferBytes: 102_400, requests: 10, lcpMs: 300, latencyMs: 200 } },
  compare: { transferPercent: 25, transferBytes: 102_400, lcpPercent: 30, lcpMs: 300 },
  endpointSpreadTop: 10,
} as const;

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
}

export interface StatusMix {
  '2xx': number;
  '3xx': number;
  '4xx': number;
  '5xx': number;
  failed: number;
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
  requestLog: string;
  screenshot?: string;
  screenshotFull?: string;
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
    maxMs: number | null;
  }>;
  vitals: { lcpMs: number | null; cls: number | null; inpMs: number | null; ttfbMs: number | null };
  /** perf findings on this route and width, not suppressed, by `details.ruleId` */
  perfAudits: Record<string, number>;
  lighthouse?: LighthouseSummary['scores'] & { formFactor: LighthouseSummary['formFactor'] };
}

/** One page whose value lies more than 3 MADs from the median of its pool, and more than the metric's floor. */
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
  direction: 'high' | 'low';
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
