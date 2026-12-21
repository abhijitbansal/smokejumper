/** A failed request that the failed-requests check does not list says why, in the row and in the list of the failed requests of the Network tab (F4). */
import type { Finding, Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import type { NetworkCall, NetworkPage } from '../src/html/extras';
import { renderHtml } from '../src/index';
import { finding, report, tab } from './helpers';

const ORIGIN = 'http://localhost:3100';

const call = (over: Partial<NetworkCall> = {}): NetworkCall => ({ method: 'GET', path: '/api/items', resourceType: 'fetch', status: 404, ...over });

/** The finding the failed-requests check makes of a request. */
const listed = (request: Partial<NonNullable<Finding['request']>> = {}, over: Partial<Finding> = {}): Finding =>
  finding({ source: 'failed-requests', route: '/products', viewports: [375], message: 'GET /api/items returned 404 (fetch)', request: { method: 'GET', url: `${ORIGIN}/api/items`, status: 404, ...request }, ...over });

/** The Network tab of a run of `/products` at 375 whose one failed request is `failed`. */
function network(failed: NetworkCall, findings: Finding[] = [], over: Partial<Report> = {}): string {
  const page: NetworkPage = { route: '/products', viewport: 375, requestLog: 'requests/products@375.json', requests: 3, failedCount: 1, failed: [failed], slowest: [], transferBytes: 100, thirdParty: { requests: 0, transferBytes: 0, share: 0 } };
  return tab(renderHtml(report(findings, over), { network: { pages: [page], notAnalyzed: [] } }), 'network');
}

/** The run record of a run whose checks were `checks`. */
const ranOnly = (...checks: string[]): Partial<Report> => ({ run: { ...report([]).run, looked: { checks, rulesOff: [] } } });

/** The words that say why: the sentence of the row, then the short one of the list; none when the request is in a finding. */
const why = (html: string): string[] => [...html.matchAll(/data-part="left-out">([^<]*)</g)].map((m) => (m[1] as string).replaceAll('&#39;', "'"));

const OTHER_CALL = ['The failed-requests check does not count it: it went to another site that is not one of your apiOrigins.', 'Not counted: not one of your apiOrigins.'];
const OTHER_SITE = [
  'The failed-requests check does not count it: of another site it counts only scripts and stylesheets, so an image, a font or an analytics request is not reported.',
  "Not counted: another site's file.",
];
const UNLISTED = [
  'The failed-requests check did not list it. Usual causes: the page asked for it ahead of time (a prefetch), or it failed after the page was checked.',
  'Not listed: maybe a prefetch.',
];
const CHECK_OFF = ['The failed-requests check did not run, so it lists no failed request.', 'Not listed: the check was off.'];

describe('a failed request that is in no finding', () => {
  it.each([
    ['an image of another site', { path: 'cdn.test/a.png', resourceType: 'image' }, OTHER_SITE],
    ['a beacon to another site', { path: 'stats.test/b', method: 'POST', resourceType: 'ping', status: undefined, failure: 'net::ERR_FAILED' }, OTHER_SITE],
    ['a call to another site', { path: 'api.other.test/v1', resourceType: 'xhr' }, OTHER_CALL],
    ['a request to this site, such as a prefetch', {}, UNLISTED],
  ])('says why for %s, in the row and in the list', (_name, over, words) => {
    expect(why(network(call(over)))).toEqual(words);
  });

  it('says that the check did not run when it did not', () => {
    expect(why(network(call(), [], ranOnly('overflow')))).toEqual(CHECK_OFF);
  });

  it('does not say that the check did not run when it did', () => {
    expect(why(network(call(), [], ranOnly('overflow', 'failed-requests')))).toEqual(UNLISTED);
  });

  it.each([
    ['of another screen size', listed({}, { viewports: [1440] })],
    ['of another page', listed({}, { route: '/cart' })],
    ['of another status', listed({ status: 500 })],
    ['of another address', listed({ url: `${ORIGIN}/api/other` })],
    ['of another check', listed({}, { source: 'console' })],
  ])('is not taken as listed by a finding %s', (_name, other) => {
    expect(why(network(call(), [other]))).toHaveLength(2);
  });
});

describe('a failed request that is in a finding says nothing more', () => {
  const long = `/api/search?q=${'a'.repeat(400)}`;

  it.each([
    ['the same address and status', call(), listed()],
    ['a query value that the log redacted', call({ path: '/api/items?token=REDACTED' }), listed({ url: `${ORIGIN}/api/items?token=other` })],
    ['an address that the page cut', call({ path: `${long.slice(0, 299)}…` }), listed({ url: `${ORIGIN}${long}` })],
    ['a script of another site', call({ path: 'cdn.test/app.js', resourceType: 'script' }), listed({ url: 'https://cdn.test/app.js' })],
    ['no answer', call({ status: undefined, failure: 'net::ERR_CONNECTION_REFUSED' }), listed({ status: undefined, failure: 'net::ERR_CONNECTION_REFUSED' })],
    ['a CORS block of another site', call({ path: 'api.other.test/v1?x=1', status: undefined, failure: 'net::ERR_FAILED' }), listed({ url: 'https://api.other.test/v1?x=1', status: undefined })],
  ])('for %s', (_name, failed, made) => {
    const html = network(failed, [made]);
    expect(why(html)).toEqual([]);
    expect(html).toContain('data-net-row="failed"');
  });

  it('for the request of a page that did not load, which the page finding lists', () => {
    const failed = call({ path: '/products', resourceType: 'document', status: 200, failure: 'net::ERR_ABORTED', pageDidNotLoad: true });
    expect(why(network(failed))).toEqual([]);
  });
});
