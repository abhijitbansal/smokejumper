import { ANALYZE, type EndpointSpread, type Outlier, type PageStats } from './types';

type Metric = Outlier['metric'];

const METRIC_ORDER: readonly Metric[] = ['transfer', 'requests', 'lcp', 'latency'];

/** the mean of the two middle values for an even count; NaN for none */
export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** the median of |x - center|, not scaled */
export function mad(values: readonly number[], center: number): number {
  return median(values.map((value) => Math.abs(value - center)));
}

/** one sample of a pool: the page it came from and its value */
interface Sample {
  page: PageStats;
  value: number;
  endpoint?: string;
}

interface Rule {
  metric: Metric;
  floor: number;
  /** a metric that flags the low side too */
  bothSides: boolean;
}

const FLOORS = ANALYZE.outlier.floors;
const RULES: Record<Metric, Rule> = {
  transfer: { metric: 'transfer', floor: FLOORS.transferBytes, bothSides: true },
  // a page that makes fewer requests costs a visitor nothing
  requests: { metric: 'requests', floor: FLOORS.requests, bothSides: false },
  lcp: { metric: 'lcp', floor: FLOORS.lcpMs, bothSides: false },
  latency: { metric: 'latency', floor: FLOORS.latencyMs, bothSides: false },
};

function judge(pool: readonly Sample[], rule: Rule): Outlier[] {
  if (pool.length < ANALYZE.outlier.minSamples) return [];
  const values = pool.map((sample) => sample.value);
  const center = median(values);
  const spread = mad(values, center);
  const found: Outlier[] = [];
  for (const sample of pool) {
    const distance = Math.abs(sample.value - center);
    if (!(distance > ANALYZE.outlier.mads * spread && distance > rule.floor)) continue;
    const direction = sample.value > center ? 'high' : 'low';
    if (direction === 'low' && !rule.bothSides) continue;
    found.push({
      metric: rule.metric,
      page: sample.page.key,
      route: sample.page.route,
      viewport: sample.page.viewport,
      value: sample.value,
      median: center,
      mad: spread,
      samples: pool.length,
      direction,
      ...(sample.endpoint === undefined ? {} : { endpoint: sample.endpoint }),
    });
  }
  return found;
}

function byViewport(pages: readonly PageStats[], pick: (page: PageStats) => number | null): Sample[][] {
  const pools = new Map<number, Sample[]>();
  for (const page of pages) {
    const value = pick(page);
    if (value === null) continue;
    const pool = pools.get(page.viewport) ?? [];
    pool.push({ page, value });
    pools.set(page.viewport, pool);
  }
  return [...pools.values()];
}

function byEndpoint(pages: readonly PageStats[]): Sample[][] {
  const pools = new Map<string, Sample[]>();
  for (const page of pages) {
    for (const entry of page.endpoints) {
      if (entry.maxMs === null) continue;
      const pool = pools.get(entry.endpoint) ?? [];
      pool.push({ page, value: entry.maxMs, endpoint: entry.endpoint });
      pools.set(entry.endpoint, pool);
    }
  }
  return [...pools.values()];
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareOutliers(a: Outlier, b: Outlier): number {
  return (
    METRIC_ORDER.indexOf(a.metric) - METRIC_ORDER.indexOf(b.metric) ||
    compareText(a.page, b.page) ||
    compareText(a.endpoint ?? '', b.endpoint ?? '')
  );
}

/** Pages that lie far from the run's median: more than 3 MADs and more than the metric's floor (D269 part 3). */
export function findOutliers(pages: readonly PageStats[]): Outlier[] {
  const found: Outlier[] = [];
  const pools: Array<[Rule, Sample[][]]> = [
    [RULES.transfer, byViewport(pages, (page) => page.transferBytes)],
    [RULES.requests, byViewport(pages, (page) => page.requests)],
    [RULES.lcp, byViewport(pages, (page) => page.vitals.lcpMs)],
    [RULES.latency, byEndpoint(pages)],
  ];
  for (const [rule, groups] of pools) {
    for (const pool of groups) found.push(...judge(pool, rule));
  }
  return found.sort(compareOutliers);
}

/** Endpoints that answer much slower on one route than on another, the widest spread first. */
export function endpointSpread(pages: readonly PageStats[]): EndpointSpread[] {
  const perEndpoint = new Map<string, Map<string, number[]>>();
  for (const page of pages) {
    for (const entry of page.endpoints) {
      if (entry.maxMs === null) continue;
      const routes = perEndpoint.get(entry.endpoint) ?? new Map<string, number[]>();
      routes.set(page.route, [...(routes.get(page.route) ?? []), entry.maxMs]);
      perEndpoint.set(entry.endpoint, routes);
    }
  }
  const spreads: EndpointSpread[] = [];
  for (const [endpoint, routes] of perEndpoint) {
    if (routes.size < 2) continue;
    const perRoute = [...routes].map(([route, values]) => ({ route, ms: median(values) })).sort((a, b) => a.ms - b.ms || compareText(a.route, b.route));
    const fastest = perRoute[0]!;
    const slowest = perRoute[perRoute.length - 1]!;
    const spreadMs = slowest.ms - fastest.ms;
    if (spreadMs === 0) continue;
    spreads.push({ endpoint, routes: routes.size, minMs: fastest.ms, maxMs: slowest.ms, spreadMs, fastestRoute: fastest.route, slowestRoute: slowest.route });
  }
  spreads.sort((a, b) => b.spreadMs - a.spreadMs || compareText(a.endpoint, b.endpoint));
  return spreads.slice(0, ANALYZE.endpointSpreadTop);
}
