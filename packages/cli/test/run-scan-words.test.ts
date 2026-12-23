/**
 * What `report.json` says of each flagged number (F6, G2): a sentence a person can read, the same for every screen size, and a
 * kind that names the direction of a size or a request count. `stats.json`, the AI pack and `analyze --print` keep their own words.
 */
import type { Report } from '@smokejumper/core';
import { COPY, PAGES_TO_COMPARE } from '@smokejumper/report';
import { describe, expect, it } from 'vitest';
import { buildFlags } from '../src/analyze/flags';
import { ANALYZE, type AnalysisStats, type Outlier, type PageDelta, type PageStats, type StatusMix } from '../src/analyze/types';
import { analysisStatsOf } from '../src/commands/run-scan';
import { anomalyLine } from '../src/commands/summary';

const AT = '2026-12-21T10:00:00.000Z';
const page = (key: string, route: string, path = route): PageStats => ({ key, route, path, viewport: 375 }) as PageStats;

const outlier = (over: Partial<Outlier>): Outlier => ({ metric: 'transfer', page: 'a@375', route: '/a', viewport: 375, value: 500_000, median: 1024, mad: 0, samples: 5, direction: 'high', ...over });

const mix = (over: Partial<StatusMix> = {}): StatusMix => ({ '2xx': 1, '3xx': 0, '4xx': 0, '5xx': 0, failed: 0, cancelled: 0, other: 0, ...over });

const delta = (over: Partial<PageDelta>): PageDelta => ({
  page: 'a@375', route: '/a', path: '/a', viewport: 375, flags: [],
  requests: { current: 1, previous: 1, delta: 0 }, transferBytes: { current: 2048, previous: 1024, delta: 1024 }, lcpMs: { current: 1800, previous: 900, delta: 900 },
  endpointsNew: [], endpointsGone: [], otherSiteNew: [], otherSiteGone: [], statusMix: { current: mix(), previous: mix() }, ...over,
});

/** The items of the report for these numbers. */
function itemsOf(outliers: Outlier[], deltas: PageDelta[] = [], pages: PageStats[] = [page('a@375', '/a')]) {
  const stats = { pages, outliers, compare: deltas.length === 0 ? null : { run: { id: 'x', ref: null }, pages: deltas }, flags: buildFlags(outliers, deltas) } as unknown as AnalysisStats;
  return analysisStatsOf(stats, AT).items ?? [];
}

describe('the terminal line of the scan (G1)', () => {
  const item = (id: string, viewport: number, route = '/a') => ({ id, kind: 'outlier-transfer', route, viewport, message: 'm' });
  const lineOf = (flags: number, items: ReturnType<typeof item>[]) => anomalyLine({ analysisStats: { computedAt: AT, passes: 15, flags, items } } as unknown as Report);

  it('counts one for a page that is flagged at three screen sizes, as the table does', () => {
    expect(lineOf(3, [item('F1', 375), item('F2', 768), item('F3', 1440)])).toBe('anomalies: 1 flagged, see the Anomalies tab of the report');
  });

  it('says "at least" when the report lists a part of the flags', () => {
    expect(lineOf(120, [item('F1', 375), item('F2', 375, '/b')])).toBe('anomalies: at least 2 flagged, see the Anomalies tab of the report');
  });

  it('says nothing with nothing flagged', () => {
    expect(lineOf(0, [])).toBeUndefined();
  });

  it('names in the report the number of pages that the scan needs to compare them (F5)', () => {
    expect(PAGES_TO_COMPARE).toBe(ANALYZE.outlier.minSamples);
    expect(COPY.anomalies.tooFew).toContain(`needs ${ANALYZE.outlier.minSamples} pages`);
  });
});

describe('the items of analysisStats', () => {
  it('say the same of two screen sizes whose typical page differs by less than a KB', () => {
    const said = itemsOf([outlier({ median: 179_200 }), outlier({ median: 179_405 })]).map((i) => i.message);

    expect(new Set(said).size).toBe(1);
  });

  it.each<[string, Partial<Outlier>, string, string]>([
    ['a heavy page', {}, 'outlier-transfer', 'It transfers 488 KB. A typical page of this run transfers 1.0 KB.'],
    ['a light page', { value: 1024, median: 435_200, direction: 'low' }, 'outlier-transfer-low', 'It transfers 1.0 KB. A typical page of this run transfers 425 KB.'],
    ['a page of several MB', { value: 3_866_726, median: 179_302 }, 'outlier-transfer', 'It transfers 3.7 MB. A typical page of this run transfers 175 KB.'],
    ['a page with many requests', { metric: 'requests', value: 71, median: 40 }, 'outlier-requests', 'It makes 71 requests. A typical page of this run makes 40.'],
    ['a page with few requests', { metric: 'requests', value: 3, median: 40, direction: 'low' }, 'outlier-requests-low', 'It makes 3 requests. A typical page of this run makes 40.'],
    ['a late main content', { metric: 'lcp', value: 1300, median: 900 }, 'outlier-lcp', 'Its main content shows after 1300 ms. On a typical page of this run it shows after 900 ms.'],
    ['a slow request', { metric: 'latency', value: 900, median: 120, endpoint: 'GET /api/cart' }, 'outlier-latency', 'GET /api/cart took 900 ms here. On the 5 page visits that made this request it usually takes 120 ms.'],
  ])('say %s in plain words', (_name, over, kind, message) => {
    expect(itemsOf([outlier(over)])).toMatchObject([{ kind, message }]);
  });

  it.each<[string, Partial<PageDelta>, string]>([
    ['more bytes', { flags: ['regression-transfer'] }, 'It transferred 1.0 KB in the earlier run and transfers 2.0 KB now (+100.0 percent).'],
    ['a later main content', { flags: ['regression-lcp'] }, 'Its main content showed after 900 ms in the earlier run and shows after 1800 ms now (+100.0 percent).'],
    ['a new request', { flags: ['endpoint-new'], endpointsNew: ['GET /api/extra'] }, 'GET /api/extra is requested now. The earlier run did not request it.'],
    ['a request that is gone', { flags: ['endpoint-gone'], endpointsGone: ['GET /api/extra'] }, 'GET /api/extra is not requested now. The earlier run requested it.'],
    [
      'new requests to other sites',
      { flags: ['endpoint-new'], otherSiteNew: ['GET ads.example.org/a', 'GET ads.example.org/b'] },
      'Other sites are asked for something the earlier run did not ask them for: 2 addresses on 1 page, at ads.example.org.',
    ],
    [
      'requests to other sites that are gone',
      { flags: ['endpoint-gone'], otherSiteGone: ['GET cdn.example.net/a'] },
      'Other sites are no longer asked for something the earlier run asked them for: 1 address on 1 page, at cdn.example.net.',
    ],
    [
      'other errors',
      { flags: ['status-mix'], statusMix: { previous: mix({ '4xx': 1 }), current: mix({ '4xx': 2, '5xx': 1, failed: 3 }) } },
      'Requests the server refused (400 to 499): 1 in the earlier run, 2 now. Server errors (500 to 599): 0 in the earlier run, 1 now. Requests the browser could not finish: 0 in the earlier run, 3 now.',
    ],
  ])('say %s in plain words', (_name, over, message) => {
    expect(itemsOf([], [delta(over)])).toMatchObject([{ kind: over.flags?.[0], message }]);
  });

  it('name the address when one route has several of them', () => {
    const pages = [page('one', '/p', '/p/1'), page('two', '/p', '/p/2')];

    const items = itemsOf([outlier({ page: 'two', route: '/p' })], [], pages);

    expect(items.map((i) => i.message)).toEqual(['/p/2: It transfers 488 KB. A typical page of this run transfers 1.0 KB.']);
  });
});
