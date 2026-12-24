import { fc, test as propertyTest } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import type { RequestLogEntry } from '@smokejumper/core';
import { comparableEndpoint } from '../src/analyze/endpoint-join';
import { buildStats } from '../src/analyze/flags';
import { buildAnalysisPack, renderAnalysisPackMarkdown } from '../src/analyze/pack';
import { buildPageStats } from '../src/analyze/stats';
import type { AnalysisStats, Flag, PageStats } from '../src/analyze/types';
import { entry, pageOf, reportOf } from './analyze-fixture';

const ORIGIN = 'http://www.shop.example';
const at = (url: string, over: Partial<RequestLogEntry> = {}): RequestLogEntry => entry({ url: url.startsWith('/') ? `${ORIGIN}${url}` : url, ...over });

type Logs = Record<string, RequestLogEntry[]>;
const passes = (logs: Logs): PageStats[] =>
  Object.entries(logs).map(([route, log]) => buildPageStats(pageOf(route, 1440, { url: `${ORIGIN}${route}` }), log, []));

/** The statistics of a run compared with an earlier one: per route, the requests of its page. */
function compared(before: Logs, now: Logs): AnalysisStats {
  return buildStats({
    report: reportOf('20261223-101500-a1b2', []),
    name: null,
    ref: null,
    pages: passes(now),
    notAnalyzed: [],
    compare: { run: { id: '20261222-101500-a1b1', ref: null, command: 'qa', baseURL: ORIGIN, startedAt: '2026-12-22T10:15:00.000Z' }, how: 'flag', pages: passes(before) },
  });
}

const endpointFlags = (stats: AnalysisStats): Flag[] => stats.flags.filter((flag) => flag.kind === 'endpoint-new' || flag.kind === 'endpoint-gone');
const said = (stats: AnalysisStats): [string, string | undefined][] => endpointFlags(stats).map((flag) => [flag.kind, flag.endpoint]);

describe('the comparison of endpoints with an address made anew for each view', () => {
  it.each([
    ['a UUID', '/api/session/9f1c2b7e-4a3d-4c1e-9b2a-0d5e6f7a8b9c', '/api/session/0a1b2c3d-1111-4222-8333-944455556666'],
    ['a hexadecimal id', '/challenge/rc/8f3a9c21d4e5b607', '/challenge/rc/1b2c3d4e5f607182'],
    ['a long number', '/api/visit/1766500000123', '/api/visit/1766500999456'],
    ['a long token of letters and digits', '/api/s/a8F3kQ9zLm2Pq7Xy', '/api/s/Zt4Lw9Qe2Rk7Mb1c'],
    ['an id inside a longer name', '/api/page-8f3a9c21d4e5/data', '/api/page-0c9b8a7f6e5d/data'],
  ])('counts two addresses that differ only in %s as one endpoint', (_name, was, is) => {
    expect(said(compared({ '/a': [at(was)] }, { '/a': [at(is)] }))).toEqual([]);
  });

  it.each([
    ['numbered pages', '/product/1', '/product/2'],
    ['names of long words', '/api/getUserProfileDetails', '/api/getUserAccountSettings'],
    ['names with a version number', '/api/getV2AccountSummary', '/api/getV3AccountSummary'],
    ['a year and a number', '/api/report-2025-12', '/api/report-2026-12'],
  ])('keeps two %s apart', (_name, was, is) => {
    expect(said(compared({ '/a': [at(was)] }, { '/a': [at(is)] }))).toEqual([
      ['endpoint-new', `GET ${is}`],
      ['endpoint-gone', `GET ${was}`],
    ]);
  });

  it('flags a new endpoint of the site beside addresses that are made anew', () => {
    const stats = compared({ '/a': [at('/rc/8f3a9c21d4e5b607')] }, { '/a': [at('/rc/1b2c3d4e5f607182'), at('/api/extra')] });
    expect(said(stats)).toEqual([['endpoint-new', 'GET /api/extra']]);
  });

  it('says a new address made anew once, however often the page asked for one', () => {
    const stats = compared({ '/a': [] }, { '/a': [at('/rc/8f3a9c21d4e5b607'), at('/rc/1b2c3d4e5f607182')] });
    expect(said(stats)).toEqual([['endpoint-new', 'GET /rc/1b2c3d4e5f607182']]);
  });
});

describe('comparableEndpoint', () => {
  const short = fc.integer({ min: 0, max: 9_999_999 });

  propertyTest.prop([short, short])('keeps any two numbers of fewer than 8 digits apart', (a, b) => {
    expect(comparableEndpoint(`GET /product/${a}`) === comparableEndpoint(`GET /product/${b}`)).toBe(a === b);
  });

  propertyTest.prop([fc.webPath()])('changes nothing when it is applied again', (path) => {
    const once = comparableEndpoint(`GET ${path === '' ? '/' : path}`);
    expect(comparableEndpoint(once)).toBe(once);
  });
});

describe('the comparison of endpoints of other sites', () => {
  const ads = (host: string) => at(`http://${host}/deliver/banner`);
  const before: Logs = { '/a': [ads('old.ads.example.org')], '/b': [] };
  const now: Logs = { '/a': [ads('ads.example.org'), ads('cdn.example.net')], '/b': [ads('ads.example.org')] };

  it('gives one flag for all new and one for all gone, whatever the number of pages and addresses', () => {
    const flags = endpointFlags(compared(before, now));
    expect(flags.map((flag) => [flag.kind, flag.thirdParty, flag.route, flag.message])).toEqual([
      ['endpoint-new', true, '/a', 'requests to other sites that the compare run did not make: 2 addresses on 2 pages, at ads.example.org, cdn.example.net'],
      ['endpoint-gone', true, '/a', 'requests to other sites that only the compare run made: 1 address on 1 page, at old.ads.example.org'],
    ]);
  });

  it('writes them on one line of the pack', () => {
    const stats = compared(before, now);
    const md = renderAnalysisPackMarkdown(buildAnalysisPack(stats, '/tmp/run', new Map()), stats);
    expect(md.split('\n').filter((line) => /^- F\d/.test(line))).toEqual([
      '- F1, F2 [endpoint-new, endpoint-gone] `requests to other sites that the compare run did not make: 2 addresses on 2 pages, at ads.example.org, cdn.example.net`; `requests to other sites that only the compare run made: 1 address on 1 page, at old.ads.example.org`',
    ]);
  });

  it('says nothing when the other sites are the same', () => {
    expect(endpointFlags(compared(now, now))).toEqual([]);
  });

  it.each([
    ['another host of the same domain', 'http://api.shop.example/v1/items', 'GET api.shop.example/v1/items'],
    ['another port of the same host', 'http://www.shop.example:8080/v1/items', 'GET www.shop.example:8080/v1/items'],
  ])('flags each new endpoint of the site itself by name: %s', (_name, url, endpoint) => {
    expect(said(compared({ '/a': [] }, { '/a': [at(url)] }))).toEqual([['endpoint-new', endpoint]]);
  });

  it('keeps the flag of an endpoint of the site when another site changed too', () => {
    const stats = compared({ '/a': [] }, { '/a': [at('/api/extra'), ads('ads.example.org')] });
    expect(endpointFlags(stats).map((flag) => [flag.endpoint, flag.thirdParty ?? false])).toEqual([
      ['GET /api/extra', false],
      [undefined, true],
    ]);
  });
});

describe('the time of an endpoint', () => {
  it('leaves out a request that the browser cancelled, such as a prefetch', () => {
    const [page] = passes({ '/a': [at('/api/items', { ms: 40 }), at('/api/items', { ms: 5000, status: undefined, failure: 'net::ERR_ABORTED' })] });
    expect(page!.endpoints).toEqual([{ endpoint: 'GET /api/items', calls: 2, maxMs: 40 }]);
  });
});

describe('the number of requests of a page', () => {
  const many = (n: number): RequestLogEntry[] => Array.from({ length: n }, (_, i) => at(`/api/item/${i}`));
  const statsOf = (odd: number): AnalysisStats => {
    const logs: Logs = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`/p${i}`, many(i === 0 ? odd : 40)]));
    return buildStats({ report: reportOf('20261223-101500-a1b2', []), name: null, ref: null, pages: passes(logs), notAnalyzed: [], compare: null });
  };

  it('is flagged when the page makes far more than the other pages', () => {
    expect(statsOf(90).flags.map((flag) => [flag.kind, flag.route])).toContainEqual(['outlier-requests', '/p0']);
  });

  it('is not flagged when the page makes far fewer: that costs a visitor nothing', () => {
    expect(statsOf(2).flags.filter((flag) => flag.kind === 'outlier-requests')).toEqual([]);
  });
});
