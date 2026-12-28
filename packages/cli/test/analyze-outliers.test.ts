import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { endpointSpread, findOutliers, mad, median } from '../src/analyze/outliers';
import type { PageStats } from '../src/analyze/types';

type Metric = 'transfer' | 'requests' | 'lcp';

function page(index: number, width: number, overrides: Partial<PageStats> = {}): PageStats {
  return {
    key: `p${index}@${width}`,
    route: `/p${index}`,
    url: `http://app.test/p${index}`,
    path: `/p${index}`,
    viewport: width,
    requestLog: `requests/p${index}@${width}.json`,
    requests: 30,
    transferBytes: 409_600,
    unsizedRequests: 0,
    thirdParty: { requests: 0, transferBytes: 0, share: null, hosts: [] },
    statusMix: { '2xx': 30, '3xx': 0, '4xx': 0, '5xx': 0, failed: 0, cancelled: 0, other: 0 },
    failedCount: 0,
    failed: [],
    cancelledCount: 0,
    cancelled: [],
    slowest: [],
    largest: [],
    duplicates: [],
    nearDuplicates: [],
    endpoints: [],
    vitals: { lcpMs: 900, cls: null, inpMs: null, ttfbMs: null },
    perfAudits: {},
    ...overrides,
  };
}

/** One page per value (route `/p<i>`), with the named metric set to the value and everything else at its default. */
function pages(width: number, metric: Metric, values: ReadonlyArray<number | null>, firstIndex = 0): PageStats[] {
  return values.map((value, i) => {
    const index = firstIndex + i;
    if (metric === 'transfer') return page(index, width, { transferBytes: value });
    if (metric === 'requests') return page(index, width, { requests: value ?? 0 });
    return page(index, width, { vitals: { lcpMs: value, cls: null, inpMs: null, ttfbMs: null } });
  });
}

function withEndpoint(values: readonly number[], endpoint = 'GET /api/cart'): PageStats[] {
  return values.map((value, i) => page(i, 1440, { endpoints: [{ endpoint, calls: 1, maxMs: value }] }));
}

const summary = (found: ReturnType<typeof findOutliers>) => found.map((o) => [o.metric, o.page, o.direction]);
const kb = (n: number) => n * 1024;

describe('median and mad', () => {
  it('median takes the middle value, or the mean of the two middle values', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('median of no values is NaN', () => {
    expect(median([])).toBeNaN();
  });

  it('mad is the unscaled median of the distances from the center', () => {
    expect(mad([20, 30, 40, 50, 70], 40)).toBe(10);
    expect(mad([5, 5, 5, 5, 9], 5)).toBe(0);
  });
});

describe('findOutliers', () => {
  it('flags the page whose transfer is far above the rest', () => {
    expect(findOutliers(pages(1440, 'transfer', [400, 410, 420, 430, 440, 2000].map(kb)))).toEqual([
      { metric: 'transfer', page: 'p5@1440', route: '/p5', viewport: 1440, value: 2_048_000, median: 435_200, mad: 15_360, samples: 6, direction: 'high' },
    ]);
  });

  it('exactly 3 MADs away is not an outlier', () => {
    expect(findOutliers(pages(1440, 'requests', [20, 30, 40, 50, 70]))).toEqual([]);
  });

  it('one more than 3 MADs away is an outlier', () => {
    expect(summary(findOutliers(pages(1440, 'requests', [20, 30, 40, 50, 71])))).toEqual([['requests', 'p4@1440', 'high']]);
  });

  it('with a MAD of 0, a difference at the floor is not an outlier', () => {
    expect(findOutliers(pages(1440, 'requests', [30, 30, 30, 30, 40]))).toEqual([]);
    expect(findOutliers(pages(1440, 'requests', [30, 30, 30, 30, 31]))).toEqual([]);
  });

  it('with a MAD of 0, a difference above the floor is an outlier', () => {
    expect(summary(findOutliers(pages(1440, 'requests', [30, 30, 30, 30, 41])))).toEqual([['requests', 'p4@1440', 'high']]);
  });

  it('four pages are too few to call one an outlier', () => {
    expect(findOutliers(pages(1440, 'requests', [30, 30, 30, 200]))).toEqual([]);
    expect(summary(findOutliers(pages(1440, 'requests', [30, 30, 30, 30, 200])))).toEqual([['requests', 'p4@1440', 'high']]);
  });

  it('widths are not pooled: a wide viewport that loads more is not an outlier', () => {
    const narrow = pages(375, 'requests', [20, 20, 20, 20, 20]);
    const wide = pages(1440, 'requests', [60, 60, 60, 60], 5);
    expect(findOutliers([...narrow, ...wide])).toEqual([]);
  });

  it('a page that transfers far less costs a visitor nothing and is not flagged, one that transfers as much more is', () => {
    expect(findOutliers(pages(1440, 'transfer', [512_000, 512_000, 512_000, 512_000, 102_400]))).toEqual([]);
    expect(summary(findOutliers(pages(1440, 'transfer', [512_000, 512_000, 512_000, 512_000, 921_600])))).toEqual([['transfer', 'p4@1440', 'high']]);
  });

  it('a fast LCP is not flagged, a slow one is', () => {
    expect(findOutliers(pages(1440, 'lcp', [900, 900, 900, 900, 100]))).toEqual([]);
    expect(summary(findOutliers(pages(1440, 'lcp', [900, 900, 900, 900, 1300])))).toEqual([['lcp', 'p4@1440', 'high']]);
  });

  it('an LCP 300 ms above the median is at the floor, not above it', () => {
    expect(findOutliers(pages(1440, 'lcp', [900, 900, 900, 900, 1200]))).toEqual([]);
  });

  it('a page without an LCP is left out of the pool', () => {
    const found = findOutliers(pages(1440, 'lcp', [900, 900, 900, 900, null, 1300]));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ metric: 'lcp', page: 'p5@1440', samples: 5 });
    expect(findOutliers(pages(1440, 'lcp', [900, 900, 900, null, 1300]))).toEqual([]);
  });

  it('a page without a size is left out of the transfer pool', () => {
    const found = findOutliers(pages(1440, 'transfer', [kb(400), kb(410), kb(420), kb(430), kb(2000), null]));
    expect(found.map((o) => o.page)).toEqual(['p4@1440']);
    expect(found[0]?.samples).toBe(5);
  });

  it('flags the page on which an endpoint is far slower than elsewhere', () => {
    expect(findOutliers(withEndpoint([100, 110, 120, 130, 900]))).toEqual([
      { metric: 'latency', page: 'p4@1440', route: '/p4', viewport: 1440, value: 900, median: 120, mad: 10, samples: 5, direction: 'high', endpoint: 'GET /api/cart' },
    ]);
  });

  it('latency pools every width of an endpoint together', () => {
    const narrow = [100, 110, 120].map((v, i) => page(i, 375, { endpoints: [{ endpoint: 'GET /api/cart', calls: 1, maxMs: v }] }));
    const wide = [130, 900].map((v, i) => page(3 + i, 1440, { endpoints: [{ endpoint: 'GET /api/cart', calls: 1, maxMs: v }] }));
    expect(findOutliers([...narrow, ...wide]).map((o) => [o.page, o.samples])).toEqual([['p4@1440', 5]]);
  });

  it('an endpoint that is faster on one page is not flagged', () => {
    expect(findOutliers(withEndpoint([500, 500, 500, 500, 50]))).toEqual([]);
  });

  it('an endpoint without a maxMs on a page is left out of its pool', () => {
    const list = withEndpoint([100, 110, 120, 130, 900]);
    list.push(page(5, 1440, { endpoints: [{ endpoint: 'GET /api/cart', calls: 1, maxMs: null }] }));
    expect(findOutliers(list).map((o) => [o.page, o.samples])).toEqual([['p4@1440', 5]]);
  });

  it('lists outliers by metric, then page', () => {
    const transfer = pages(1440, 'transfer', [kb(400), kb(410), kb(420), kb(430), kb(440), kb(2000)]);
    const requests = pages(1440, 'requests', [90, 30, 30, 30, 30, 30]);
    const merged = transfer.map((p, i) => ({ ...p, requests: requests[i]?.requests ?? 30 }));
    expect(summary(findOutliers(merged))).toEqual([
      ['transfer', 'p5@1440', 'high'],
      ['requests', 'p0@1440', 'high'],
    ]);
  });

  it.each([
    ['a then b', ['GET /api/a', 'GET /api/b']],
    ['b then a', ['GET /api/b', 'GET /api/a']],
  ])('lists two latency outliers of one page by endpoint, whichever the page lists first (%s)', (_order, names) => {
    const slow = (index: number) => names.map((endpoint) => ({ endpoint, calls: 1, maxMs: index === 4 ? 900 : 100 + index }));
    const list = [0, 1, 2, 3, 4].map((i) => page(i, 1440, { endpoints: slow(i) }));
    expect(findOutliers(list).map((o) => [o.page, o.endpoint])).toEqual([['p4@1440', 'GET /api/a'], ['p4@1440', 'GET /api/b']]);
  });

  it('gives an outlier of a page metric no endpoint key', () => {
    const [found] = findOutliers(pages(1440, 'requests', [30, 30, 30, 30, 90]));
    expect(found).toBeDefined();
    expect(Object.keys(found!)).not.toContain('endpoint');
  });

  it('lists outliers of one metric by page', () => {
    const list = [...pages(1440, 'requests', [200, 30, 30, 30, 30, 30, 200])];
    expect(findOutliers(list).map((o) => o.page)).toEqual(['p0@1440', 'p6@1440']);
  });
});

describe('endpointSpread', () => {
  const calls = (route: string, endpoint: string, maxMs: number, i: number) =>
    page(i, 1440, { route, key: `${route.slice(1)}${i}@1440`, endpoints: [{ endpoint, calls: 1, maxMs }] });

  it('gives the spread of the median per route, and leaves out equal and single-route endpoints', () => {
    const list = [
      calls('/a', 'GET /api/cart', 80, 0),
      calls('/a', 'GET /api/cart', 120, 1),
      calls('/b', 'GET /api/cart', 700, 2),
      calls('/a', 'GET /api/me', 50, 3),
      calls('/b', 'GET /api/me', 50, 4),
      calls('/a', 'GET /api/once', 900, 5),
    ];
    expect(endpointSpread(list)).toEqual([
      { endpoint: 'GET /api/cart', routes: 2, minMs: 100, maxMs: 700, spreadMs: 600, fastestRoute: '/a', slowestRoute: '/b' },
    ]);
  });

  it('keeps the ten widest spreads, the widest first', () => {
    const list: PageStats[] = [];
    for (let n = 1; n <= 12; n += 1) {
      list.push(calls('/a', `GET /api/e${n}`, 100, list.length));
      list.push(calls('/b', `GET /api/e${n}`, 100 + n * 10, list.length));
    }
    const spread = endpointSpread(list);
    expect(spread).toHaveLength(10);
    expect(spread.map((s) => s.spreadMs)).toEqual([120, 110, 100, 90, 80, 70, 60, 50, 40, 30]);
    expect(spread[0]?.endpoint).toBe('GET /api/e12');
  });

  it('breaks a tie on the spread by the endpoint name', () => {
    const list = [
      calls('/a', 'GET /api/z', 100, 0),
      calls('/b', 'GET /api/z', 400, 1),
      calls('/a', 'GET /api/b', 100, 2),
      calls('/b', 'GET /api/b', 400, 3),
    ];
    expect(endpointSpread(list).map((s) => s.endpoint)).toEqual(['GET /api/b', 'GET /api/z']);
  });

  it('picks the fastest and the slowest route of three, whatever order they come in', () => {
    const list = [calls('/x', 'GET /api/e', 300, 0), calls('/y', 'GET /api/e', 100, 1), calls('/z', 'GET /api/e', 200, 2)];
    expect(endpointSpread(list)).toEqual([{ endpoint: 'GET /api/e', routes: 3, minMs: 100, maxMs: 300, spreadMs: 200, fastestRoute: '/y', slowestRoute: '/x' }]);
  });

  it('gives a tie for the fastest route to the name that sorts first, and for the slowest to the one that sorts last', () => {
    const fastest = [calls('/c', 'GET /api/e', 100, 0), calls('/b', 'GET /api/e', 100, 1), calls('/a', 'GET /api/e', 100, 2), calls('/d', 'GET /api/e', 400, 3)];
    expect(endpointSpread(fastest)[0]).toMatchObject({ fastestRoute: '/a', slowestRoute: '/d' });
    const slowest = [calls('/a', 'GET /api/e', 100, 0), calls('/b', 'GET /api/e', 400, 1), calls('/d', 'GET /api/e', 400, 2), calls('/c', 'GET /api/e', 400, 3)];
    expect(endpointSpread(slowest)[0]).toMatchObject({ fastestRoute: '/a', slowestRoute: '/d' });
  });

  it('ignores a page where the endpoint has no maxMs', () => {
    const list = [
      calls('/a', 'GET /api/x', 100, 0),
      page(1, 1440, { route: '/b', key: 'b1@1440', endpoints: [{ endpoint: 'GET /api/x', calls: 1, maxMs: null }] }),
    ];
    expect(endpointSpread(list)).toEqual([]);
  });
});

describe('properties', () => {
  const metrics: Metric[] = ['transfer', 'requests', 'lcp'];

  test.prop([fc.integer({ min: 0, max: 5_000_000 }), fc.integer({ min: 1, max: 40 })], { numRuns: 200 })(
    'findOutliers never flags a run whose pages are all alike',
    (value, count) => {
      for (const metric of metrics) {
        expect(findOutliers(pages(1440, metric, Array<number>(count).fill(value)))).toEqual([]);
      }
      expect(findOutliers(withEndpoint(Array<number>(count).fill(value)))).toEqual([]);
    },
  );

  const counts = fc.array(
    fc.tuple(fc.oneof({ weight: 4, arbitrary: fc.integer({ min: 100, max: 110 }) }, { weight: 1, arbitrary: fc.integer({ min: 0, max: 400 }) }), fc.double({ min: 0, max: 1, noNaN: true })),
    { minLength: 5, maxLength: 30 },
  );

  test.prop([counts], { numRuns: 200 })('findOutliers gives the same outliers whatever order the pages come in', (rows) => {
    const list = rows.map(([requests], i) => page(i, 1440, { requests }));
    const shuffled = rows.map(([, key], i) => ({ key, page: list[i]! })).sort((a, b) => a.key - b.key).map((r) => r.page);
    expect(findOutliers(shuffled)).toEqual(findOutliers(list));
  });

  it('the order property is not vacuous: a fixed run has outliers whichever way it is listed', () => {
    const list = pages(1440, 'requests', [30, 30, 30, 30, 30, 30, 90, 91, 25]);
    const forward = findOutliers(list);
    expect(forward.map((o) => o.page)).toEqual(['p6@1440', 'p7@1440']);
    expect(findOutliers([...list].reverse())).toEqual(forward);
  });
});
