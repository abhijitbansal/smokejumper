import { describe, expect, it } from 'vitest';
import { REQUEST_LOG_KEYS, type Finding, type PageResult, type RequestLogEntry } from '@smokejumper/core';
import { buildPageStats, callPath, parseRequestLog } from '../src/analyze/stats';

const e = (over: Partial<RequestLogEntry>): RequestLogEntry => ({
  method: 'GET',
  url: 'http://app.test/x',
  status: 200,
  resourceType: 'fetch',
  phase: 'load',
  ...over,
});

const PAGE: PageResult = {
  route: '/pricing',
  url: 'http://app.test/pricing',
  viewport: 1440,
  kind: 'page',
  status: 200,
  durationMs: 100,
  metrics: { lcpMs: 1200, cls: 0.01, inpMs: null, ttfbMs: 35 },
  screenshot: 'screenshots/pricing@1440.png',
  requestLog: 'requests/pricing@1440.json',
};

const LOG: RequestLogEntry[] = [
  e({ url: 'http://app.test/pricing', resourceType: 'document', ms: 40, transferBytes: 20_480 }),
  e({ url: 'http://app.test/app.js', resourceType: 'script', ms: 30, transferBytes: 307_200, cacheControl: 'public, max-age=31536000' }),
  e({ url: 'http://app.test/api/plans?currency=usd', ms: 120, transferBytes: 2_048 }),
  e({ url: 'http://app.test/api/plans?currency=eur', ms: 900, transferBytes: 2_048 }),
  e({ url: 'http://app.test/api/plans?currency=eur', ms: 100, transferBytes: 2_048 }),
  e({ url: 'http://cdn.test/font.woff2', resourceType: 'font', ms: 15, transferBytes: 51_200 }),
  e({ url: 'http://app.test/api/missing', status: 404, ms: 10, transferBytes: 512 }),
  { method: 'POST', url: 'http://app.test/api/track', resourceType: 'xhr', phase: 'load', failure: 'net::ERR_FAILED', ms: 5 },
  e({ url: 'data:image/png;base64,AAAA', resourceType: 'image' }),
];

const finding = (over: Partial<Finding> & { ruleId?: string }): Finding => {
  const { ruleId, ...rest } = over;
  return {
    id: 'f',
    fingerprint: 'fp',
    source: 'perf',
    severity: 'low',
    status: 'new',
    gating: false,
    route: '/pricing',
    url: 'http://app.test/pricing',
    viewports: [1440],
    message: 'm',
    evidence: {} as Finding['evidence'],
    ...(ruleId ? { details: { ruleId } } : {}),
    ...rest,
  };
};

describe('buildPageStats', () => {
  it('counts requests and bytes, and says how many requests had no size', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s).toMatchObject({ key: 'pricing@1440', path: '/pricing', requests: 8, transferBytes: 385_536, unsizedRequests: 1 });
  });

  it('copies the page identity and the paths the report has', () => {
    const s = buildPageStats({ ...PAGE, specId: 'checkout', screenshotFull: 'screenshots/pricing@1440-full.png' }, LOG, []);
    expect(s).toMatchObject({
      route: '/pricing',
      url: 'http://app.test/pricing',
      viewport: 1440,
      specId: 'checkout',
      requestLog: 'requests/pricing@1440.json',
      screenshot: 'screenshots/pricing@1440.png',
      screenshotFull: 'screenshots/pricing@1440-full.png',
    });
  });

  it('takes the path of a URL with a query from the page url', () => {
    const s = buildPageStats({ ...PAGE, url: 'http://app.test/pricing?plan=pro' }, [], []);
    expect(s.path).toBe('/pricing?plan=pro');
  });

  it('gives the third-party share of the bytes', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s.thirdParty).toEqual({
      requests: 1,
      transferBytes: 51_200,
      share: 0.1328,
      hosts: [{ host: 'cdn.test', requests: 1, transferBytes: 51_200 }],
    });
  });

  it('names the 5 third-party hosts with the most bytes, then requests, then name', () => {
    const hosts = [
      ['a.test', 100, 1],
      ['b.test', 100, 2],
      ['c.test', 100, 2],
      ['d.test', 900, 1],
      ['e.test', 50, 1],
      ['f.test', 40, 1],
    ] as const;
    const log: RequestLogEntry[] = [];
    for (const [host, bytes, count] of hosts) {
      for (let i = 0; i < count; i++) log.push(e({ url: `http://${host}/f${i}.js`, resourceType: 'script', transferBytes: bytes / count }));
    }
    const s = buildPageStats(PAGE, log, []);
    expect(s.thirdParty.hosts).toEqual([
      { host: 'd.test', requests: 1, transferBytes: 900 },
      { host: 'b.test', requests: 2, transferBytes: 100 },
      { host: 'c.test', requests: 2, transferBytes: 100 },
      { host: 'a.test', requests: 1, transferBytes: 100 },
      { host: 'e.test', requests: 1, transferBytes: 50 },
    ]);
    expect(s.thirdParty.requests).toBe(8);
  });

  it('sorts each request into one status class, failure first', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s.statusMix).toEqual({ '2xx': 6, '3xx': 0, '4xx': 1, '5xx': 0, failed: 1, cancelled: 0, other: 0 });
  });

  it.each([
    [199, 'other'],
    [200, '2xx'],
    [299, '2xx'],
    [300, '3xx'],
    [399, '3xx'],
    [400, '4xx'],
    [499, '4xx'],
    [500, '5xx'],
    [599, '5xx'],
    [600, 'other'],
  ] as const)('puts status %i in class %s', (status, cls) => {
    const s = buildPageStats(PAGE, [e({ status })], []);
    expect(s.statusMix).toEqual({ '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, failed: 0, cancelled: 0, other: 0, [cls]: 1 });
  });

  it.each([
    [399, 0],
    [400, 1],
  ])('counts status %i in failedCount: %i', (status, count) => {
    const s = buildPageStats(PAGE, [e({ status })], []);
    expect([s.failedCount, s.failed.length]).toEqual([count, count]);
  });

  it('counts a call with a browser error as failed even when it has a status, and one with no status as other', () => {
    const s = buildPageStats(PAGE, [e({ status: 200, failure: 'net::ERR_CONNECTION_RESET' }), e({ status: undefined, url: 'http://app.test/y' })], []);
    expect(s.statusMix).toEqual({ '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, failed: 1, cancelled: 0, other: 1 });
  });

  it.each([
    ['after a 200', 200, 0, 1],
    ['with no status', undefined, 0, 1],
    ['after a 399', 399, 0, 1],
    ['after a 400', 400, 1, 0],
  ])('counts a call the browser aborted %s as cancelled unless the status refused it', (_name, status, failed, cancelled) => {
    const s = buildPageStats(PAGE, [e({ status, failure: 'net::ERR_ABORTED' })], []);
    expect([s.statusMix.failed, s.statusMix.cancelled]).toEqual([failed, cancelled]);
    expect([s.failedCount, s.failed.length, s.cancelledCount, s.cancelled.length]).toEqual([failed, failed, cancelled, cancelled]);
  });

  // what a run records for a page that answers with a download: a finding with no load, and the document request aborted
  const notLoaded = (over: Partial<Finding> = {}): Finding =>
    finding({ source: 'page', severity: 'high', gating: true, message: 'Page did not load: page.goto: Download is starting', details: { kind: 'unreachable' }, ...over });
  const downloadLog = [e({ url: 'http://app.test/pricing', resourceType: 'document', status: 200, failure: 'net::ERR_ABORTED' })];

  it('counts the request of a page that did not load as failed, not as cancelled (F3)', () => {
    const s = buildPageStats(PAGE, downloadLog, [notLoaded()]);
    expect([s.statusMix.failed, s.statusMix.cancelled, s.failedCount, s.cancelledCount]).toEqual([1, 0, 1, 0]);
    expect(s.failed[0]).toMatchObject({ path: '/pricing', pageDidNotLoad: true });
  });

  it.each([
    ['no such finding', []],
    ['the finding is of another width', [notLoaded({ viewports: [375] })]],
    ['the finding is of another route', [notLoaded({ route: '/other' })]],
    ['the finding is of another URL of the route', [notLoaded({ url: 'http://app.test/pricing?plan=b' })]],
    ['the page finding is of another kind', [notLoaded({ details: { kind: 'redirected-offsite' } })]],
  ])('leaves an aborted document request cancelled when %s', (_name, findings) => {
    const s = buildPageStats(PAGE, downloadLog, findings);
    expect([s.failedCount, s.cancelledCount]).toEqual([0, 1]);
    expect(s.cancelled[0]).not.toHaveProperty('pageDidNotLoad');
  });

  it('leaves an aborted call of a page that did not load cancelled when it is not the document', () => {
    const s = buildPageStats(PAGE, [e({ url: 'http://app.test/api/x', failure: 'net::ERR_ABORTED' })], [notLoaded()]);
    expect([s.failedCount, s.cancelledCount]).toEqual([0, 1]);
  });

  it('lists the cancelled calls apart, by path', () => {
    const aborted = (path: string) => e({ url: `http://app.test${path}`, failure: 'net::ERR_ABORTED' });
    const s = buildPageStats(PAGE, [aborted('/b'), aborted('/a'), e({ url: 'http://app.test/c', status: 500 })], []);
    expect(s.cancelled.map((c) => c.path)).toEqual(['/a', '/b']);
    expect(s.failed.map((c) => c.path)).toEqual(['/c']);
  });

  it('keeps as many failed and cancelled calls as it is asked for, and 10 slowest and largest whatever is asked', () => {
    const log = Array.from({ length: 30 }, (_, i) => e({ url: `http://app.test/p${i}`, ms: i, transferBytes: i, status: i % 2 === 0 ? 500 : 200, failure: i % 2 === 0 ? undefined : 'net::ERR_ABORTED' }));
    const s = buildPageStats(PAGE, log, [], { problemCalls: 12 });
    expect([s.failed.length, s.failedCount, s.cancelled.length, s.cancelledCount, s.slowest.length, s.largest.length]).toEqual([12, 15, 12, 15, 10, 10]);
  });

  it('lists the failed calls by path', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s.failedCount).toBe(2);
    expect(s.failed.map((c) => c.path)).toEqual(['/api/missing', '/api/track']);
  });

  it('lists the slowest calls first', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s.slowest.slice(0, 3).map((c) => [c.path, c.ms])).toEqual([
      ['/api/plans?currency=eur', 900],
      ['/api/plans?currency=usd', 120],
      ['/api/plans?currency=eur', 100],
    ]);
  });

  it('breaks a tie of slowest calls by path, then method', () => {
    const log = [
      e({ url: 'http://app.test/b', ms: 50 }),
      e({ url: 'http://app.test/a', ms: 50, method: 'POST' }),
      e({ url: 'http://app.test/a', ms: 50 }),
    ];
    const s = buildPageStats(PAGE, log, []);
    expect(s.slowest.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /a', 'POST /a', 'GET /b']);
  });

  it('lists the largest calls first and names another origin by its host', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s.largest.slice(0, 2).map((c) => [c.path, c.transferBytes])).toEqual([
      ['/app.js', 307_200],
      ['cdn.test/font.woff2', 51_200],
    ]);
  });

  it('finds a call repeated with the same query', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s.duplicates).toEqual([{ method: 'GET', path: '/api/plans?currency=eur', count: 2 }]);
  });

  it('finds a path called with different queries', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s.nearDuplicates).toEqual([{ method: 'GET', path: '/api/plans', count: 3, queries: 2 }]);
  });

  it('lists fetch and xhr endpoints without the query', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(s.endpoints).toEqual([
      { endpoint: 'GET /api/missing', calls: 1, maxMs: 10 },
      { endpoint: 'GET /api/plans', calls: 3, maxMs: 900 },
      { endpoint: 'POST /api/track', calls: 1, maxMs: 5 },
    ]);
  });

  // the first call to a host opens the connection that the later ones find open: that is no slow endpoint
  it('counts no connection setup into the time of an endpoint, and all of a slow answer', () => {
    const timed = (ms: number, dnsMs: number | null, connectMs: number | null) => ({ ms, timing: { dnsMs, connectMs, ttfbMs: 100, downloadMs: 5 } });
    const maxOf = (...calls: Array<ReturnType<typeof timed>>) => buildPageStats(PAGE, calls.map((over) => e({ url: 'http://api.test/a', ...over })), []).endpoints.map((x) => x.maxMs);
    expect(maxOf(timed(700, 200, 390))).toEqual([110]);
    expect(maxOf(timed(700, 200, 390), timed(150, 0, 0))).toEqual([150]);
    expect(maxOf(timed(700, null, null))).toEqual([700]);
    // the phases are rounded one by one, so their sum can pass the whole
    expect(maxOf(timed(10, 5, 6))).toEqual([0]);
  });

  it('gives an endpoint with no timing a null maxMs', () => {
    const s = buildPageStats(PAGE, [e({ url: 'http://app.test/api/a' })], []);
    expect(s.endpoints).toEqual([{ endpoint: 'GET /api/a', calls: 1, maxMs: null }]);
  });

  it('keeps the three response headers of a call and no other', () => {
    const s = buildPageStats(PAGE, LOG, []);
    expect(Object.keys(s.largest[0]).sort()).toEqual(['cacheControl', 'method', 'ms', 'path', 'resourceType', 'status', 'transferBytes']);
  });

  it('copies the vitals, null for one the page never reported', () => {
    expect(buildPageStats(PAGE, LOG, []).vitals).toEqual({ lcpMs: 1200, cls: 0.01, inpMs: null, ttfbMs: 35 });
    expect(buildPageStats({ ...PAGE, metrics: {} }, LOG, []).vitals).toEqual({ lcpMs: null, cls: null, inpMs: null, ttfbMs: null });
  });

  it('a log with no sizes (a 0.1.0 run) has a null transfer, not zero', () => {
    const log = LOG.map(({ transferBytes: _drop, ...rest }) => rest);
    const s = buildPageStats(PAGE, log, []);
    expect(s.transferBytes).toBeNull();
    expect(s.thirdParty.transferBytes).toBeNull();
    expect(s.thirdParty.share).toBeNull();
    expect(s.largest).toEqual([]);
    expect(s.unsizedRequests).toBe(s.requests);
    expect(s.slowest.length).toBeGreaterThan(0);
  });

  it('an empty log gives zero requests and empty lists', () => {
    const s = buildPageStats(PAGE, [], []);
    expect(s.requests).toBe(0);
    expect(s.transferBytes).toBeNull();
    expect(s.duplicates).toEqual([]);
    expect(s.endpoints).toEqual([]);
  });

  it('does not count the redirect of a call as a second call (D592)', () => {
    const sent = (status: number) => e({ url: 'http://app.test/guide', status });
    expect(buildPageStats(PAGE, [sent(307), sent(200)], []).duplicates).toEqual([]);
    // two calls that are both sent on are still two, and a 304 answers a call of its own
    expect(buildPageStats(PAGE, [sent(302), sent(200), sent(302), sent(200)], []).duplicates).toEqual([{ method: 'GET', path: '/guide', count: 2 }]);
    expect(buildPageStats(PAGE, [sent(200), sent(304)], []).duplicates).toEqual([{ method: 'GET', path: '/guide', count: 2 }]);
  });

  it('two calls that differ only in a redacted value are one duplicate, not a near-duplicate', () => {
    const log = [e({ url: 'http://app.test/api/me?token=REDACTED' }), e({ url: 'http://app.test/api/me?token=REDACTED' })];
    const s = buildPageStats(PAGE, log, []);
    expect(s.duplicates[0].count).toBe(2);
    expect(s.nearDuplicates).toEqual([]);
  });

  it('keeps at most 10 calls in each list', () => {
    const many = Array.from({ length: 12 }, (_, i) => e({ url: `http://app.test/p${String(i).padStart(2, '0')}`, ms: 10 + i, transferBytes: 100 + i, status: 500 }));
    const s = buildPageStats(PAGE, many, []);
    expect(s.slowest).toHaveLength(10);
    expect(s.largest).toHaveLength(10);
    expect(s.failed).toHaveLength(10);
    expect(s.failedCount).toBe(12);
    expect(s.slowest[0].ms).toBe(21);
  });

  it('keeps at most 10 duplicate groups, the largest first', () => {
    const log: RequestLogEntry[] = [];
    for (let i = 0; i < 12; i++) for (let k = 0; k < 2 + (i === 11 ? 1 : 0); k++) log.push(e({ url: `http://app.test/d${String(i).padStart(2, '0')}` }));
    const s = buildPageStats(PAGE, log, []);
    expect(s.duplicates).toHaveLength(10);
    expect(s.duplicates[0]).toEqual({ method: 'GET', path: '/d11', count: 3 });
  });

  it('counts perf findings of this route and width by rule, without the suppressed ones', () => {
    const findings = [
      finding({ ruleId: 'large-js' }),
      finding({ ruleId: 'large-js', status: 'suppressed' }),
      finding({ ruleId: 'no-cache-static' }),
      finding({ ruleId: 'large-js', route: '/about' }),
      finding({ ruleId: 'heavy-page', viewports: [375] }),
      finding({ source: 'overflow' as Finding['source'] }),
    ];
    const s = buildPageStats(PAGE, LOG, findings);
    expect(s.perfAudits).toEqual({ 'large-js': 1, 'no-cache-static': 1 });
    expect(Object.keys(s.perfAudits)).toEqual(['large-js', 'no-cache-static']);
  });

  it('counts a perf finding whose viewports hold the page width among others', () => {
    const s = buildPageStats(PAGE, [], [finding({ ruleId: 'heavy-page', viewports: [375, 1440] })]);
    expect(s.perfAudits).toEqual({ 'heavy-page': 1 });
  });

  it('copies the Lighthouse scores when the page has them', () => {
    const lighthouse = {
      formFactor: 'mobile' as const,
      scores: { performance: 0.9, accessibility: 1, bestPractices: null, seo: 0.8 },
      opportunities: [],
      report: 'lighthouse/x.json',
    };
    const s = buildPageStats({ ...PAGE, lighthouse }, LOG, []);
    expect(s.lighthouse).toEqual({ formFactor: 'mobile', performance: 0.9, accessibility: 1, bestPractices: null, seo: 0.8 });
    expect('lighthouse' in buildPageStats(PAGE, LOG, [])).toBe(false);
  });
});

describe('callPath', () => {
  it.each(['data:image/png;base64,AAAA', 'blob:http://app.test/1', 'about:blank', 'not a url'])('gives null for %s, which is no network call', (url) => {
    expect(callPath(url, 'http://app.test')).toBeNull();
  });

  it('gives pathname and search on the page origin, without the search on request', () => {
    expect(callPath('http://app.test/a?b=1', 'http://app.test')).toBe('/a?b=1');
    expect(callPath('http://app.test/a?b=1', 'http://app.test', { query: false })).toBe('/a');
  });

  it('puts the host in front of a call to another origin', () => {
    expect(callPath('https://cdn.test:8443/a.js?v=2', 'http://app.test')).toBe('cdn.test:8443/a.js?v=2');
    expect(callPath('https://cdn.test/a.js?v=2', 'http://app.test', { query: false })).toBe('cdn.test/a.js');
  });

  it('treats the same host on another scheme as another origin', () => {
    expect(callPath('https://app.test/a', 'http://app.test')).toBe('app.test/a');
  });
});

describe('parseRequestLog', () => {
  it.each([null, {}, 'x', 3])('gives null for %j, which is not a list', (raw) => {
    expect(parseRequestLog(raw)).toBeNull();
  });

  it('drops an item without a method, a url or a resource type and counts it', () => {
    const r = parseRequestLog([e({}), { url: 'http://app.test/x' }, 'x', null]);
    expect(r?.entries).toHaveLength(1);
    expect(r?.dropped).toBe(3);
  });

  it('copies only the request log keys: a cookie, a set-cookie or an authorization value never passes', () => {
    const r = parseRequestLog([
      { ...e({}), cookie: 'sid=1', 'set-cookie': 'sid=2', authorization: 'Bearer abc', headers: { cookie: 'sid=3' } },
    ]);
    const keys = Object.keys(r!.entries[0]);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(REQUEST_LOG_KEYS as readonly string[]).toContain(k);
    expect(JSON.stringify(r!.entries)).not.toMatch(/sid=|Bearer/);
  });

  it('redacts a URL that reached the file with its token', () => {
    const r = parseRequestLog([e({ url: 'http://app.test/a?token=abc123' })]);
    expect(r!.entries[0].url).toBe('http://app.test/a?token=REDACTED');
  });

  it('redacts a token that reached the file in the failure text or the method', () => {
    const r = parseRequestLog([e({ failure: 'net::ERR at https://h/x?token=abc123', method: 'GET?token=abc123' })]);
    expect(r!.entries[0].failure).toBe('net::ERR at https://h/x?token=REDACTED');
    expect(JSON.stringify(r!.entries)).not.toContain('abc123');
  });

  it('leaves out a field of the wrong type and keeps the entry', () => {
    const r = parseRequestLog([{ ...e({}), transferBytes: '12', timing: 'fast', fromCache: 'yes' }]);
    expect(r!.dropped).toBe(0);
    expect(r!.entries).toHaveLength(1);
    for (const k of ['transferBytes', 'timing', 'fromCache']) expect(k in r!.entries[0]).toBe(false);
  });

  it('keeps a field of the right type, a timing included', () => {
    const timing = { dnsMs: 1, connectMs: null, ttfbMs: 20, downloadMs: 3 };
    const raw = { ...e({}), transferBytes: 12, fromCache: true, ms: 5, timing, contentType: 'text/css', renderBlocking: false };
    const r = parseRequestLog([raw]);
    expect(r!.entries[0]).toEqual(raw);
  });

  it('leaves out a timing whose value is not a number or null', () => {
    const r = parseRequestLog([{ ...e({}), timing: { dnsMs: 1, connectMs: 'x', ttfbMs: 20, downloadMs: 3 } }]);
    expect('timing' in r!.entries[0]).toBe(false);
  });

  it('leaves out a NaN or infinite number', () => {
    const r = parseRequestLog([{ ...e({}), ms: Number.NaN, transferBytes: Number.POSITIVE_INFINITY }]);
    expect('ms' in r!.entries[0]).toBe(false);
    expect('transferBytes' in r!.entries[0]).toBe(false);
  });
});
