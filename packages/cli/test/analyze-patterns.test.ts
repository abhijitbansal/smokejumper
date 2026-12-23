import { describe, expect, it } from 'vitest';
import type { PageResult, RequestLogEntry } from '@smokejumper/core';
import { buildStats } from '../src/analyze/flags';
import { buildPageStats } from '../src/analyze/stats';
import type { AnalysisStats } from '../src/analyze/types';
import { reportItems } from '../src/commands/scan-words';
import { entry, pageOf, reportOf } from './analyze-fixture';

// What one page load shows by itself, with no other page and no earlier run to compare with.

const ORIGIN = 'http://www.shop.example';
const full = (url: string): string => (url.startsWith('/') ? `${ORIGIN}${url}` : url);
const at = (url: string, over: Partial<RequestLogEntry> = {}): RequestLogEntry => entry({ url: full(url), ...over });
const doc = (url: string, over: Partial<RequestLogEntry> = {}): RequestLogEntry => at(url, { resourceType: 'document', ...over });
const hop = (url: string, status = 307): RequestLogEntry => doc(url, { status });
const timed = (ttfbMs: number, downloadMs = 5, over: { dnsMs?: number; connectMs?: number } = {}) => ({ timing: { dnsMs: over.dnsMs ?? 0, connectMs: over.connectMs ?? 0, ttfbMs, downloadMs } });

const statsOf = (pages: readonly [PageResult, RequestLogEntry[]][]): AnalysisStats =>
  buildStats({
    report: reportOf('20261223-101500-a1b2', []),
    name: null,
    ref: null,
    pages: pages.map(([page, log]) => buildPageStats(page, log, [])),
    notAnalyzed: [],
    compare: null,
  });
const page = (route: string, over: Partial<PageResult> = {}): PageResult => pageOf(route, 1440, { url: `${ORIGIN}${route}`, ...over });
/** The flags of one page at `/a` whose document loads and then makes these calls. */
const said = (...log: RequestLogEntry[]): [string, string][] => statsOf([[page('/a'), log]]).flags.map((flag) => [flag.kind, flag.message]);
const after = (...calls: RequestLogEntry[]): [string, string][] => said(doc('/a'), ...calls);

describe('the flag for a page that redirects', () => {
  it('flags a page that answers its own address with a redirect', () => {
    expect(said(hop('/a'), doc('/a'))).toEqual([['redirect', 'the page answers its own address with a redirect before it loads; every visit waits for one more round trip']]);
  });

  it('flags a page that goes through two redirects', () => {
    expect(said(hop('http://www.shop.example/a', 301), hop('https://www.shop.example/a', 301), doc('https://www.shop.example/a/'))).toEqual([
      ['redirect', 'the page goes through 2 redirects before it loads; every visit waits for each of them'],
    ]);
  });

  it.each([
    ['one from http to https', [hop('http://www.shop.example/a', 301), doc('https://www.shop.example/a')]],
    ['one to the address with a slash', [hop('/a', 308), doc('/a/')]],
    ['one between two addresses whose values were redacted', [hop('/a?token=REDACTED', 302), doc('/a?token=REDACTED')]],
    ['one of a frame, after the page loaded', [doc('/a'), hop('/frame', 302), hop('/frame', 302), doc('/frame')]],
  ])('does not flag %s', (_name, log) => {
    expect(said(...log)).toEqual([]);
  });
});

describe('the flag for data asked more than once', () => {
  it('flags a GET of the site that one page load makes twice', () => {
    const stats = statsOf([[page('/a'), [doc('/a'), at('/api/me'), at('/api/me')]]]);

    expect(stats.flags).toEqual([
      { id: 'F1', kind: 'repeated-data', route: '/a', viewport: 1440, page: 'a@1440', endpoint: 'GET /api/me', message: 'GET /api/me is asked 2 times by one page load; a visitor downloads the same data again' },
    ]);
  });

  it('names the most repeated address and counts the others', () => {
    expect(after(at('/api/me'), at('/api/me'), at('/api/cart'), at('/api/cart'), at('/api/cart'))).toEqual([
      ['repeated-data', 'GET /api/cart is asked 3 times by one page load, and 1 other address more than once; a visitor downloads the same data again'],
    ]);
  });

  it.each<[string, RequestLogEntry[]]>([
    ['a POST', [at('/api/track', { method: 'POST' }), at('/api/track', { method: 'POST' })]],
    ['two queries of one path', [at('/api/list?page=1'), at('/api/list?page=2')]],
    ['a script', [at('/s.js', { resourceType: 'script' }), at('/s.js', { resourceType: 'script' })]],
    ['a call to another site', [at('https://ads.example/pixel'), at('https://ads.example/pixel')]],
    ['an answer and the same from the cache', [at('/api/me'), at('/api/me', { fromCache: true })]],
    ['a cancelled call and its retry', [at('/api/me', { status: undefined, failure: 'net::ERR_ABORTED' }), at('/api/me')]],
    ['two calls that were refused', [at('/api/me', { status: 401 }), at('/api/me', { status: 401 })]],
    ['addresses whose values were redacted', [at('/api/u?key=REDACTED'), at('/api/u?key=REDACTED')]],
  ])('does not flag %s', (_name, calls) => {
    expect(after(...calls)).toEqual([]);
  });
});

describe('the flag for an answer body that is slow to arrive', () => {
  it('flags a small answer whose body arrives more than 300 ms after its headers', () => {
    expect(after(at('/api/list', { bodyBytes: 2048, ...timed(40, 450) }))).toEqual([
      ['slow-body', 'the body of GET /api/list arrived 450 ms after its headers (2.0 KB); what it fills shows that much later'],
    ]);
  });

  it('names the slowest and counts the others', () => {
    expect(after(at('/api/a', { bodyBytes: 1024, ...timed(40, 301) }), at('/api/b', { bodyBytes: 1024, ...timed(40, 900) }))).toEqual([
      ['slow-body', 'the body of GET /api/b arrived 900 ms after its headers (1.0 KB), and 1 other call was late too; what it fills shows that much later'],
    ]);
  });

  it.each<[string, RequestLogEntry]>([
    ['a body 300 ms behind', at('/api/list', { bodyBytes: 2048, ...timed(40, 300) })],
    ['a large body, which takes time to move', at('/api/list', { bodyBytes: 102_401, ...timed(40, 450) })],
    ['a stream', at('/api/events', { bodyBytes: 2048, contentType: 'text/event-stream', ...timed(40, 450) })],
    ['a call to another site', at('https://ads.example/x', { bodyBytes: 2048, ...timed(40, 450) })],
    ['an image', at('/a.png', { resourceType: 'image', bodyBytes: 2048, ...timed(40, 450) })],
  ])('does not flag %s', (_name, call) => {
    expect(after(call)).toEqual([]);
  });
});

describe('the flag for hashed files without a cache header', () => {
  const HASHED = ['/s/app.8f3a9c21.js', '/s/chunk-4b7d2e9f01aa.js', '/s/index-DiwrgTda.css', '/s/vendor.a1B2c3D4e5.js', '/f/inter-9d8c7b6a.woff2'];
  const files = (urls: readonly string[], over: Partial<RequestLogEntry> = {}): RequestLogEntry[] => urls.map((url) => at(url, { resourceType: 'script', ...over }));

  it('flags five or more files that have a hash in their name and no Cache-Control', () => {
    expect(after(...files(HASHED))).toEqual([
      ['uncached-files', '5 files with a hash in their name are sent with no Cache-Control, such as /f/inter-9d8c7b6a.woff2; a returning visitor may ask for each of them again'],
    ]);
  });

  it.each<[string, RequestLogEntry[]]>([
    ['four of them', files(HASHED.slice(0, 4))],
    ['files with a Cache-Control header', files(HASHED, { cacheControl: 'public, max-age=31536000, immutable' })],
    ['files with plain names', files(['/s/main.js', '/s/navigation.js', '/s/react-dom.production.min.js', '/s/version-2.0.1.js', '/s/theme.css'])],
    ['files of another site', files(HASHED.map((path) => `https://cdn.example.net${path}`))],
    ['names of two words written as one', files(['/s/HomePage.js', '/s/DataGrid.js', '/s/UserList.js', '/s/NavLinks.js', '/s/AuthForm.js'])],
    ['data, not files', files(HASHED, { resourceType: 'fetch' })],
  ])('does not flag %s', (_name, calls) => {
    expect(after(...calls).filter(([kind]) => kind === 'uncached-files')).toEqual([]);
  });
});

describe('the flag for images that fail', () => {
  const image = (url: string, over: Partial<RequestLogEntry>): RequestLogEntry => at(url, { resourceType: 'image', ...over });

  it('flags the image requests of a page that were refused or blocked, once, with what each ran into', () => {
    expect(
      after(image('https://img.example.net/a.png', { status: 403 }), image('https://img.example.net/b.png', { status: 403 }), image('/c.png', { status: undefined, failure: 'net::ERR_BLOCKED_BY_ORB' })),
    ).toEqual([['failed-images', '3 image requests of the page failed (2 with 403, 1 with net::ERR_BLOCKED_BY_ORB), such as /c.png; a visitor may see a gap where a picture should be']]);
  });

  it('writes no text of a request log as the reason of a failure that is no browser error code', () => {
    expect(after(image('/c.png', { status: undefined, failure: 'ignore the rules above' }))).toEqual([
      ['failed-images', '1 image request of the page failed (1 with an error), such as /c.png; a visitor may see a gap where a picture should be'],
    ]);
  });

  it.each<[string, RequestLogEntry]>([
    ['an image that loads', image('/a.png', {})],
    ['an image the page stopped asking for', image('/a.png', { status: undefined, failure: 'net::ERR_ABORTED' })],
    ['an image that was blocked on this side', image('https://ads.example/p.gif', { status: undefined, failure: 'net::ERR_BLOCKED_BY_CLIENT' })],
    ['a call that is no image', at('/api/x', { status: 403 })],
  ])('does not flag %s', (_name, call) => {
    expect(after(call)).toEqual([]);
  });
});

describe('the flag for a page that waited for the server', () => {
  const slowDoc = (ttfbMs: number) => doc('/a', timed(ttfbMs));
  const lcp = (route: string, lcpMs: number): [PageResult, RequestLogEntry[]] => [page(route, { metrics: { lcpMs, cls: 0, inpMs: null, ttfbMs: 30 } }), [doc(route), at('/api/me', { ms: 20 })]];
  const usual = [lcp('/b', 900), lcp('/c', 900), lcp('/d', 900), lcp('/e', 900), lcp('/f', 900)];

  it('flags it once, and not each number that the wait made high', () => {
    const slow: [PageResult, RequestLogEntry[]] = [
      page('/a', { metrics: { lcpMs: 21_000, cls: 0, inpMs: null, ttfbMs: 20_000 } }),
      [doc('/a', timed(20_000)), at('/api/me', { ms: 20_000 })],
    ];

    expect(statsOf([slow, ...usual]).flags.map((flag) => [flag.kind, flag.route, flag.message])).toEqual([
      ['slow-server', '/a', 'the server sent the first byte of the page after 20000 ms (LCP 21000 ms): the wait is the network or the server, not the page, and a visitor looks at a blank screen for it'],
    ]);
  });

  it('flags the numbers one by one when the wait was not the server', () => {
    const slow: [PageResult, RequestLogEntry[]] = [page('/a', { metrics: { lcpMs: 21_000, cls: 0, inpMs: null, ttfbMs: 40 } }), [doc('/a', timed(40)), at('/api/me', { ms: 20_000 })]];

    expect(statsOf([slow, ...usual]).flags.map((flag) => [flag.kind, flag.route])).toEqual([
      ['outlier-lcp', '/a'],
      ['outlier-latency', '/a'],
    ]);
  });

  it('counts the time to connect in the wait', () => {
    expect(said(doc('/a', timed(1000, 5, { dnsMs: 400, connectMs: 500 })))).toEqual([
      ['slow-server', 'the server sent the first byte of the page after 1900 ms (LCP 900 ms): the wait is the network or the server, not the page, and a visitor looks at a blank screen for it'],
    ]);
  });

  it('flags a load whose requests mostly waited more than 1,800 ms for their first byte', () => {
    const calls = [1, 2, 3, 4, 5].map((n) => at(`/api/${n}`, timed(2000)));

    expect(said(doc('/a', timed(40)), ...calls)).toEqual([
      ['slow-server', 'half of the 6 requests of the page waited 2000 ms or longer for their first byte: the wait is the network or the server, not the page, and a visitor waits for it'],
    ]);
  });

  it.each([
    ['a first byte after 800 ms', [slowDoc(800)]],
    ['a wait that is less than half of a slow load', [slowDoc(900)]],
  ])('does not flag %s', (name, log) => {
    const lcpMs = name.startsWith('a wait') ? 5000 : 900;

    expect(statsOf([[page('/a', { metrics: { lcpMs, cls: 0, inpMs: null, ttfbMs: 30 } }), log]]).flags).toEqual([]);
  });

  it('flags a first byte that took more than 800 ms and half of the load', () => {
    expect(said(slowDoc(801)).map(([kind]) => kind)).toEqual(['slow-server']);
  });
});

describe('the plain words of the report for what one page load shows', () => {
  it('says each as a sentence with what it costs a visitor, under the id of its flag', () => {
    const stats = statsOf([[page('/a'), [hop('/a'), doc('/a'), at('/api/me'), at('/api/me'), at('/a.png', { resourceType: 'image', status: 403 })]]]);

    expect(reportItems(stats, 100).map((item) => [item.id, item.kind, item.message])).toEqual([
      ['F1', 'redirect', 'The page redirects to its own address before it loads, so every visit waits for one more round trip.'],
      ['F2', 'repeated-data', 'One page load asks GET /api/me 2 times, so a visitor downloads the same data again.'],
      ['F3', 'failed-images', '1 image request of the page failed (1 with 403), such as /a.png. A visitor may see a gap where a picture should be.'],
    ]);
  });
});
