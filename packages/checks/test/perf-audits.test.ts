import { describe, expect, it } from 'vitest';
import { fingerprint, type RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF } from '@smokejumper/spec';
import { auditRequests, slowLoadIssue } from '../src/perf-audits';
import { e, opts, only } from './perf-audits-shared';

describe('auditRequests: the addresses it reads', () => {
  // each row would be a finding of several audits under an http address: no header, over the size limits, render-blocking
  const heavy = { resourceType: 'script', transferBytes: 900_000, bodyBytes: 900_000, contentType: 'application/javascript', renderBlocking: true, ms: 12_000 } as const;
  const rules = (url: string) => auditRequests([e({ ...heavy, url })], opts).map((i) => i.ruleId).filter((id) => id !== 'heavy-page');

  it.each(['blob:http://app.test/6f9b1c2a-0d3e-4a6b-9c1d-2e3f4a5b6c7d', 'data:text/javascript;base64,YWxlcnQoMSk='])('gives no finding about %s', (url) => {
    expect(rules(url)).toEqual([]);
  });

  it.each(['http://app.test/bundle.js', 'https://app.test/bundle.js'])('reads %s', (url) => {
    expect(rules(url)).toContain('large-js');
  });
});

describe('auditRequests: uncompressed-text', () => {
  it.each<[string, Partial<RequestLogEntry>]>([
    ['just over 10 KB of JSON', { bodyBytes: 10241, contentType: 'application/json' }],
    ['an identity encoding', { bodyBytes: 20000, contentType: 'text/html', contentEncoding: 'identity' }],
    ['an empty encoding', { bodyBytes: 20000, contentType: 'text/plain', contentEncoding: '' }],
    ['an API origin', { url: 'http://api.test/x', bodyBytes: 20000, contentType: 'application/json' }],
    ['CSS with a charset parameter', { bodyBytes: 20000, contentType: 'text/css; charset=utf-8' }],
    ['a +json type', { bodyBytes: 20000, contentType: 'application/problem+json' }],
    ['a +xml type', { bodyBytes: 20000, contentType: 'application/atom+xml' }],
    ['SVG', { bodyBytes: 20000, contentType: 'image/svg+xml' }],
    ['legacy JavaScript', { bodyBytes: 20000, contentType: 'application/x-javascript' }],
    ['a web manifest', { bodyBytes: 20000, contentType: 'application/manifest+json' }],
  ])('fires on %s', (_name, over) => {
    expect(only('uncompressed-text', [e(over)])).toEqual(['uncompressed-text']);
  });

  it.each<[string, Partial<RequestLogEntry>]>([
    ['exactly 10 KB', { bodyBytes: 10240, contentType: 'application/json' }],
    ['gzip', { bodyBytes: 20000, contentType: 'application/json', contentEncoding: 'gzip' }],
    ['a PNG', { bodyBytes: 20000, contentType: 'image/png' }],
    ['an event stream', { bodyBytes: 20000, contentType: 'text/event-stream' }],
    ['another origin', { url: 'http://other.test/x', bodyBytes: 20000, contentType: 'application/json' }],
    ['a 404', { status: 404, bodyBytes: 20000, contentType: 'application/json' }],
    ['a cached response', { bodyBytes: 20000, contentType: 'application/json', fromCache: true }],
    ['no body size', { contentType: 'application/json' }],
    ['no content type', { bodyBytes: 20000 }],
  ])('does not fire on %s', (_name, over) => {
    expect(only('uncompressed-text', [e(over)])).toEqual([]);
  });

  it('reports the body size against the threshold, in KB with one decimal', () => {
    const [issue] = auditRequests([e({ url: 'http://app.test/api/raw.json?v=2', bodyBytes: 20000, contentType: 'application/json' })], opts);
    expect(issue).toMatchObject({
      ruleId: 'uncompressed-text',
      severity: 'low',
      target: 'uncompressed-text /api/raw.json?v=2',
      message: '/api/raw.json?v=2 (application/json, 19.5 KB) was sent without compression',
      actual: 20000,
      threshold: 10240,
      unit: 'bytes',
      url: 'http://app.test/api/raw.json?v=2',
      path: '/api/raw.json?v=2',
    });
  });

  it('moves with the configured threshold', () => {
    const log = [e({ bodyBytes: 3000, contentType: 'application/json' })];
    const at = (uncompressedTextMinKb: number) => auditRequests(log, { ...opts, thresholds: { ...DEFAULT_PERF, uncompressedTextMinKb } }).map((i) => i.ruleId);
    expect([at(2), at(3)]).toEqual([['uncompressed-text'], []]);
  });
});

describe('auditRequests: no-cache-static', () => {
  it.each<[string, Partial<RequestLogEntry>]>([
    ['a script with no header', { resourceType: 'script' }],
    ['an image with no-store among others, in any case', { resourceType: 'image', cacheControl: 'No-Store, private' }],
    ['a font with an empty header', { resourceType: 'font', cacheControl: '' }],
    ['a stylesheet', { resourceType: 'stylesheet' }],
    ['media', { resourceType: 'media' }],
  ])('fires on %s', (_name, over) => {
    expect(only('no-cache-static', [e(over)])).toEqual(['no-cache-static']);
  });

  it.each<[string, Partial<RequestLogEntry>]>([
    ['max-age=0 (a header is present)', { resourceType: 'script', cacheControl: 'public, max-age=0' }],
    ['an API fetch with no header (measured on /api/*)', { resourceType: 'fetch' }],
    ['a 404 image answered with no-store (measured)', { resourceType: 'image', status: 404, cacheControl: 'private, no-cache, no-store' }],
    ['a script on another origin', { resourceType: 'script', url: 'http://other.test/x.js' }],
    ['a POST', { resourceType: 'script', method: 'POST' }],
    ['a document', { resourceType: 'document' }],
    ['a directive that only contains no-store in its name', { resourceType: 'script', cacheControl: 'max-age=600, x-no-store-ish=1' }],
  ])('does not fire on %s', (_name, over) => {
    expect(only('no-cache-static', [e(over)])).toEqual([]);
  });

  it.each<[string, Partial<RequestLogEntry>, string]>([
    ['no header', { resourceType: 'script' }, '/x has no Cache-Control header'],
    ['no-store', { resourceType: 'script', cacheControl: 'private, no-store' }, '/x is served with Cache-Control: no-store'],
  ])('words the message for %s', (_name, over, message) => {
    const [issue] = auditRequests([e(over)], opts);
    expect(issue).toMatchObject({ ruleId: 'no-cache-static', severity: 'info', target: 'no-cache-static /x', message, unit: 'bytes' });
  });
});

describe('auditRequests: large-js', () => {
  it.each<[string, Partial<RequestLogEntry>]>([
    ['one byte over 300 KB', { resourceType: 'script', transferBytes: 307201 }],
    ['a script on another origin', { resourceType: 'script', url: 'http://other.test/v.js', transferBytes: 400000 }],
  ])('fires on %s', (_name, over) => {
    expect(only('large-js', [e(over)])).toEqual(['large-js']);
  });

  it.each<[string, Partial<RequestLogEntry>]>([
    ['exactly 300 KB', { resourceType: 'script', transferBytes: 307200 }],
    ['the measured largest chunk, 72,064 bytes', { resourceType: 'script', transferBytes: 72064 }],
    ['a stylesheet of 400,000 bytes', { resourceType: 'stylesheet', transferBytes: 400000 }],
    ['a 404', { resourceType: 'script', status: 404, transferBytes: 400000 }],
    ['no transfer size', { resourceType: 'script' }],
  ])('does not fire on %s', (_name, over) => {
    expect(only('large-js', [e(over)])).toEqual([]);
  });

  it('words the message and measures the transfer', () => {
    const [issue] = auditRequests([e({ url: 'http://app.test/_next/big.js', resourceType: 'script', transferBytes: 400000, cacheControl: 'max-age=600' })], opts);
    expect(issue).toMatchObject({
      ruleId: 'large-js',
      severity: 'low',
      target: 'large-js /_next/big.js',
      message: '/_next/big.js transfers 390.6 KB of JavaScript (over 300 KB)',
      actual: 400000,
      threshold: 307200,
      unit: 'bytes',
    });
  });
});

describe('auditRequests: heavy-page', () => {
  const part = (bytes: number, over: Partial<RequestLogEntry> = {}) => e({ transferBytes: bytes, ...over });

  it('fires when the transfer is one byte over 3 MB, on one issue named heavy-page', () => {
    const issues = auditRequests([part(1_572_864, { url: 'http://app.test/a' }), part(1_572_865, { url: 'http://app.test/b' })], opts);
    expect(issues).toEqual([
      {
        ruleId: 'heavy-page',
        severity: 'low',
        target: 'heavy-page',
        message: 'The page transfers 3072.0 KB in 2 requests (over 3072 KB)',
        actual: 3_145_729,
        threshold: 3_145_728,
        unit: 'bytes',
      },
    ]);
  });

  it('does not fire at exactly 3 MB', () => {
    expect(only('heavy-page', [part(1_572_864, { url: 'http://app.test/a' }), part(1_572_864, { url: 'http://app.test/b' })])).toEqual([]);
  });

  it('counts every origin and every status', () => {
    const log = [part(1_000_000, { status: 404 }), part(1_000_000, { url: 'http://other.test/x' }), part(1_145_729, { status: 500 })];
    expect(only('heavy-page', log)).toEqual(['heavy-page']);
  });

  it('skips an entry with no transfer size but still counts it as a request', () => {
    const [issue] = auditRequests([part(3_000_000, { url: 'http://app.test/a' }), e({ url: 'http://app.test/b' }), part(145_729, { url: 'http://app.test/c' })], opts);
    expect(issue).toMatchObject({ ruleId: 'heavy-page', actual: 3_145_729, message: 'The page transfers 3072.0 KB in 3 requests (over 3072 KB)' });
  });
});

describe('auditRequests: slow-api', () => {
  it.each<[string, Partial<RequestLogEntry>]>([
    ['a fetch one millisecond over', { ms: 1001 }],
    ['an XHR to an API origin with a 500', { resourceType: 'xhr', url: 'http://api.test/x', ms: 5000, status: 500 }],
  ])('fires on %s', (_name, over) => {
    expect(only('slow-api', [e(over)])).toEqual(['slow-api']);
  });

  it.each<[string, Partial<RequestLogEntry>]>([
    ['exactly 1000 ms', { ms: 1000 }],
    ['a script', { resourceType: 'script', ms: 5000 }],
    ['another origin', { url: 'http://other.test/x', ms: 5000 }],
    ['a failed request', { ms: 5000, failure: 'net::ERR_ABORTED' }],
    ['a request with no status', { ms: 5000, status: undefined }],
    ['a request with no time', {}],
  ])('does not fire on %s', (_name, over) => {
    expect(only('slow-api', [e(over)])).toEqual([]);
  });

  it('gives one slow-api issue per method and path, with the slowest time', () => {
    const issues = auditRequests([e({ url: 'http://app.test/api/a?x=1', ms: 1200 }), e({ url: 'http://app.test/api/a?x=1', ms: 3400 })], opts);
    expect(issues.map((i) => [i.ruleId, i.target, i.actual, i.threshold, i.unit, i.severity, i.message])).toEqual([
      ['slow-api', 'slow-api GET /api/a?x=1', 3400, 1000, 'ms', 'low', 'GET /api/a?x=1 took 3400 ms (over 1000 ms)'],
    ]);
  });

  it('keeps a POST and a GET of one path apart', () => {
    const issues = auditRequests([e({ url: 'http://app.test/api/a', ms: 2000 }), e({ method: 'POST', url: 'http://app.test/api/a', ms: 2000 })], opts);
    expect(issues.map((i) => i.target)).toEqual(['slow-api GET /api/a', 'slow-api POST /api/a']);
  });
});

describe('auditRequests: slow-request', () => {
  // a finished same-origin fetch of /api/x?v=1; a finished script of another site; an own fetch with no `ms` that is still open
  const own = (ms: number, extra: Partial<RequestLogEntry> = {}): RequestLogEntry => e({ url: 'http://app.test/api/x?v=1', ms, ...extra });
  const thirdParty = (ms: number): RequestLogEntry => e({ url: 'https://cdn.example.test/lib.js?v=9', resourceType: 'script', ms });
  const pending = (pendingMs: number, extra: Partial<RequestLogEntry> = {}): RequestLogEntry =>
    e({ url: 'http://app.test/api/x?v=1', status: undefined, pendingMs, ...extra });
  const slow = (log: RequestLogEntry[], extra: Partial<typeof opts> = {}) => auditRequests(log, { ...opts, ...extra }).filter((i) => i.ruleId === 'slow-request');
  const targets = (log: RequestLogEntry[], extra: Partial<typeof opts> = {}) => slow(log, extra).map((i) => i.target);

  it.each<[number, string[]]>([
    [5000, []],
    [5001, ['slow-request warn GET /api/x']],
    [10000, ['slow-request warn GET /api/x']],
    [10001, ['slow-request fail GET /api/x']],
  ])('slowRequest at %i ms gives %j, with no query in the target', (ms, expected) => expect(targets([own(ms)])).toEqual(expected));

  it('a warning over the warn limit words the duration with one decimal and the limit it went over', () => {
    expect(slow([own(7000)])[0]).toMatchObject({
      severity: 'medium', band: 'warn', actual: 7000, threshold: 5000, unit: 'ms',
      message: 'GET /api/x took 7.0 s (over 5 s)', path: '/api/x?v=1', url: 'http://app.test/api/x?v=1',
    });
    expect(slow([own(7000)])[0]!.gates).toBeUndefined();
  });

  it('a finished request over the limit on the page origin gates', () => {
    expect(slow([own(12000)])[0]).toMatchObject({
      severity: 'high', gates: true, band: 'fail', actual: 12000, threshold: 10000, unit: 'ms',
      message: 'GET /api/x took 12.0 s (over 10 s)', path: '/api/x?v=1',
    });
  });
  it('a finished request over the limit on a configured API origin gates', () => {
    const [issue] = slow([thirdParty(12000)], { apiOrigins: ['https://cdn.example.test'] });
    expect(issue).toMatchObject({ target: 'slow-request fail GET cdn.example.test/lib.js', gates: true });
  });
  it('a slow request to another site is a warning however long it takes', () => {
    const [issue] = slow([thirdParty(12000)]);
    expect(issue).toMatchObject({
      target: 'slow-request warn GET cdn.example.test/lib.js', severity: 'medium', band: 'warn', threshold: 5000,
      message: 'GET cdn.example.test/lib.js took 12.0 s (over 5 s; another site, so it does not fail the run)',
    });
    expect(issue!.gates).toBeUndefined();
  });
  it('a request still pending after the limit warns and never gates', () => {
    const [issue] = slow([pending(11200)]);
    expect(issue).toMatchObject({
      target: 'slow-request warn GET /api/x', severity: 'medium', band: 'warn', pending: true, actual: 11200, threshold: 10000,
      message: 'GET /api/x did not finish within 10 s',
    });
    expect(issue!.gates).toBeUndefined();
  });
  it('a request pending under the limit is not judged', () => expect(targets([pending(9000)])).toEqual([]));
  it('a request pending exactly at the limit is not judged', () => expect(targets([pending(10000)])).toEqual([]));
  it('the limits move with the thresholds', () => {
    const thresholds = { ...DEFAULT_PERF, slowWarnMs: 2000, slowFailMs: 3000 };
    expect(targets([own(2500), pending(3500)], { thresholds })).toEqual(['slow-request warn GET /api/x']);
    expect(slow([own(2500)], { thresholds })[0]).toMatchObject({ message: 'GET /api/x took 2.5 s (over 2 s)', threshold: 2000 });
    expect(slow([pending(3500)], { thresholds })[0]).toMatchObject({ message: 'GET /api/x did not finish within 3 s', threshold: 3000 });
  });
  it.each<[string, RequestLogEntry]>([
    ['a failed request', own(12000, { failure: 'net::ERR_FAILED' })],
    ['an EventSource', own(12000, { resourceType: 'eventsource' })],
    ['a WebSocket', own(12000, { resourceType: 'websocket' })],
    ['a finished event stream', own(12000, { contentType: 'text/event-stream; charset=utf-8' })],
    ['an open event stream', pending(60000, { status: 200, contentType: 'text/event-stream' })],
    ['media', own(12000, { resourceType: 'media' })],
    ['a failed pending-looking request', pending(60000, { failure: 'net::ERR_ABORTED' })],
  ])('slowRequest does not count %s', (_n, entry) => expect(targets([entry])).toEqual([]));
  // The browser reports a request finished only once the page has read the body, so an answered request with an unread
  // body (a fire-and-forget fetch, a framework prefetch) is open for ever: it is not hung and is not warned about.
  // Known limit (D313): a body that stalls after its headers looks the same from the browser, so it is not warned about either.
  it('a request that was answered and has not finished is not "did not finish", whatever its type', () => {
    expect(targets([pending(11200, { status: 200, contentType: 'application/x-ndjson' })])).toEqual([]);
    expect(targets([pending(61_000, { status: 200, contentType: 'application/json' })])).toEqual([]);
    expect(targets([pending(11200, { status: 404 })])).toEqual([]);
    // positive control: the same request with no response yet is the one that warns
    expect(targets([pending(11200)])).toEqual(['slow-request warn GET /api/x']);
  });
  it('a path of perf.longRequests is never counted, finished or pending, and other paths still are', () => {
    const log = [own(12000), pending(60000), { ...own(12000), url: 'http://app.test/api/other' }];
    expect(targets(log, { longRequests: ['/API/x'] })).toEqual(['slow-request fail GET /api/other']);
    // positive control: with no list all three are counted, the first two under one target
    expect(targets(log)).toEqual(['slow-request fail GET /api/other', 'slow-request fail GET /api/x', 'slow-request warn GET /api/x']);
  });
  it('a longRequests glob matches the pathname, not the query', () => {
    expect(targets([own(12000)], { longRequests: ['/api/*'] })).toEqual([]);
    expect(targets([own(12000, { url: 'http://app.test/other?next=/api/x' })], { longRequests: ['/api/x'] })).toEqual(['slow-request fail GET /other']);
  });
  it('gives one issue per target with the slowest time, whatever the query', () => {
    const log = [own(6000), { ...own(8000), url: 'http://app.test/api/x?v=2' }];
    expect(slow(log).map((i) => [i.target, i.actual])).toEqual([['slow-request warn GET /api/x', 8000]]);
  });
  it('a warning and a failure of one path have different targets', () => {
    const log = [own(6000), { ...own(12000), url: 'http://app.test/api/x?v=2' }];
    expect(targets(log)).toEqual(['slow-request fail GET /api/x', 'slow-request warn GET /api/x']);
  });
  it('slow-api is not raised for a request that slow-request reports', () => {
    const rules = auditRequests([own(7000)], opts).map((i) => i.ruleId);
    expect(rules).toContain('slow-request');
    expect(rules).not.toContain('slow-api');
  });
  it('slow-api is still raised for a 2 s API call (positive control)', () => {
    expect(auditRequests([own(2000)], opts).map((i) => i.ruleId)).toEqual(['slow-api']);
  });
  it('slow-api is still raised for a 7 s call that slow-request does not count (an event stream or a listed path)', () => {
    const stream = own(7000, { contentType: 'text/event-stream' });
    expect(auditRequests([stream], opts).map((i) => i.ruleId)).toEqual(['slow-api']);
    expect(auditRequests([own(7000)], { ...opts, longRequests: ['/api/**'] }).map((i) => i.ruleId)).toEqual(['slow-api']);
  });
  it('slow-request still reports with devServer', () => {
    expect(targets([own(12000)], { devServer: true })).toEqual(['slow-request fail GET /api/x']);
  });
});

describe('slowLoadIssue', () => {
  it.each<[number | null, string | null]>([
    [null, null],
    [0, null],
    // the time is read in the page's own world, so a page can hand back a value that is no time at all
    [NaN, null],
    [Infinity, null],
    [5000, null],
    [5001, 'slow-load warn'],
    [10000, 'slow-load warn'],
    [10001, 'slow-load fail'],
  ])('slowLoadIssue(%s) has target %s', (ms, target) => expect(slowLoadIssue(ms, DEFAULT_PERF)?.target ?? null).toBe(target));

  it('a warning words the time with one decimal and the limit it went over, and does not gate', () => {
    const issue = slowLoadIssue(7000, DEFAULT_PERF)!;
    expect(issue).toMatchObject({
      ruleId: 'slow-load', severity: 'medium', band: 'warn', actual: 7000, threshold: 5000, unit: 'ms',
      message: 'Page took 7.0 s to load (over 5 s)',
    });
    expect(issue.gates).toBeUndefined();
  });

  it('a failure is high, gates, and carries the fail limit', () => {
    expect(slowLoadIssue(12000, DEFAULT_PERF)).toMatchObject({
      ruleId: 'slow-load', severity: 'high', band: 'fail', gates: true, actual: 12000, threshold: 10000, unit: 'ms',
      message: 'Page took 12.0 s to load (over 10 s)',
    });
  });

  it('the band is part of the target, so a baselined warning does not cover a failure', () => {
    const warn = slowLoadIssue(7000, DEFAULT_PERF)!;
    const fail = slowLoadIssue(12000, DEFAULT_PERF)!;
    expect(fingerprint('perf', '/p', warn.target)).not.toBe(fingerprint('perf', '/p', fail.target));
  });

  it('the limits move with the thresholds, and a half second shows in the message', () => {
    const thresholds = { ...DEFAULT_PERF, slowWarnMs: 1000, slowFailMs: 2500 };
    expect(slowLoadIssue(1500, thresholds)).toMatchObject({ target: 'slow-load warn', threshold: 1000, message: 'Page took 1.5 s to load (over 1 s)' });
    expect(slowLoadIssue(3000, thresholds)).toMatchObject({ target: 'slow-load fail', threshold: 2500, message: 'Page took 3.0 s to load (over 2.5 s)' });
  });
});

describe('auditRequests: render-blocking', () => {
  it.each<[string, Partial<RequestLogEntry>]>([
    ['a blocking script of 400 bytes', { resourceType: 'script', renderBlocking: true, transferBytes: 400 }],
    ['a blocking script of unknown size', { resourceType: 'script', renderBlocking: true }],
    ['a blocking stylesheet one byte over 20 KB', { resourceType: 'stylesheet', renderBlocking: true, transferBytes: 20481 }],
    ['a blocking script on another origin', { resourceType: 'script', renderBlocking: true, url: 'http://other.test/b.js' }],
  ])('fires on %s', (_name, over) => {
    expect(only('render-blocking', [e(over)])).toEqual(['render-blocking']);
  });

  it.each<[string, Partial<RequestLogEntry>]>([
    ['a blocking stylesheet of exactly 20 KB', { resourceType: 'stylesheet', renderBlocking: true, transferBytes: 20480 }],
    ['the measured 907-byte Next stylesheet', { resourceType: 'stylesheet', renderBlocking: true, transferBytes: 907 }],
    ['a stylesheet of unknown size', { resourceType: 'stylesheet', renderBlocking: true }],
    ['a script that is not blocking', { resourceType: 'script', renderBlocking: false }],
    ['a script with no blocking flag', { resourceType: 'script' }],
    ['a blocking image', { resourceType: 'image', renderBlocking: true, transferBytes: 400000 }],
    ['a blocking script that answered 404', { resourceType: 'script', renderBlocking: true, status: 404 }],
  ])('does not fire on %s', (_name, over) => {
    expect(only('render-blocking', [e(over)])).toEqual([]);
  });

  it('words the message for a script and for a stylesheet', () => {
    const issues = auditRequests(
      [
        e({ url: 'http://app.test/b.js', resourceType: 'script', renderBlocking: true, transferBytes: 400, cacheControl: 'max-age=600' }),
        e({ url: 'http://app.test/b.css', resourceType: 'stylesheet', renderBlocking: true, transferBytes: 30000, cacheControl: 'max-age=600' }),
      ],
      opts,
    );
    expect(issues.map((i) => [i.ruleId, i.severity, i.target, i.message, i.actual, i.threshold, i.unit])).toEqual([
      ['render-blocking', 'info', 'render-blocking /b.css', '/b.css is a render-blocking stylesheet of 29.3 KB (over 20 KB)', 30000, 20480, 'bytes'],
      ['render-blocking', 'info', 'render-blocking /b.js', '/b.js is a render-blocking script in the head', 400, 0, 'bytes'],
    ]);
  });
});

describe('auditRequests: status, case and whitespace', () => {
  const script = (status: number) => e({ resourceType: 'script', transferBytes: 400_000, status });

  it.each<[number, string[]]>([
    [199, []],
    [200, ['large-js']],
    [299, ['large-js']],
    [300, []],
  ])('a script answered %i gives %j for large-js', (status, expected) => {
    expect(only('large-js', [script(status)])).toEqual(expected);
  });

  it('reads a content type and an encoding in any case, with spaces around them', () => {
    const log = [e({ bodyBytes: 20000, contentType: ' Application/JSON ; charset=utf-8', contentEncoding: ' Identity ' })];
    expect(only('uncompressed-text', log)).toEqual(['uncompressed-text']);
  });

  it('reads a Cache-Control that is only spaces as missing, and no-store in any case with spaces around it', () => {
    const issues = auditRequests(
      [e({ url: 'http://app.test/a.js', resourceType: 'script', cacheControl: '   ' }), e({ url: 'http://app.test/b.js', resourceType: 'script', cacheControl: 'max-age=1,  NO-STORE ' })],
      opts,
    );
    expect(issues.map((i) => i.message)).toEqual(['/a.js has no Cache-Control header', '/b.js is served with Cache-Control: no-store']);
  });

  it.each<[string, Partial<RequestLogEntry>, number]>([
    ['the transfer size', { transferBytes: 900, bodyBytes: 700 }, 900],
    ['the body size when there is no transfer size', { bodyBytes: 700 }, 700],
    ['0 when neither is known', {}, 0],
  ])('no-cache-static measures %s', (_name, over, actual) => {
    const [issue] = auditRequests([e({ resourceType: 'script', ...over })], opts);
    expect(issue?.actual).toBe(actual);
  });
});

describe('auditRequests: shape, order and dev server', () => {
  it('names another origin by host in the target and the path', () => {
    expect(auditRequests([e({ url: 'https://cdn.test/v.js', resourceType: 'script', transferBytes: 400000 })], opts)[0]).toMatchObject({
      target: 'large-js cdn.test/v.js',
      path: '/v.js',
      url: 'https://cdn.test/v.js',
    });
  });

  it('names an API origin by host too, and an own request by path alone', () => {
    const issues = auditRequests([e({ url: 'http://api.test/orders', resourceType: 'xhr', ms: 2000 }), e({ url: 'http://app.test/orders', ms: 2000 })], opts);
    expect(issues.map((i) => i.target)).toEqual(['slow-api GET /orders', 'slow-api GET api.test/orders']);
  });

  it('returns nothing for an empty log', () => expect(auditRequests([], opts)).toEqual([]));

  it('gives the same rule and target once, with the larger actual', () => {
    const issues = auditRequests(
      [e({ url: 'http://app.test/b.js', resourceType: 'script', transferBytes: 400000, cacheControl: 'x' }), e({ url: 'http://app.test/b.js', resourceType: 'script', transferBytes: 500000, cacheControl: 'x' })],
      opts,
    );
    expect(issues.map((i) => [i.ruleId, i.target, i.actual])).toEqual([['large-js', 'large-js /b.js', 500000]]);
  });

  it('keeps the larger actual when it comes first', () => {
    const issues = auditRequests(
      [e({ url: 'http://app.test/b.js', resourceType: 'script', transferBytes: 500000, cacheControl: 'x' }), e({ url: 'http://app.test/b.js', resourceType: 'script', transferBytes: 400000, cacheControl: 'x' })],
      opts,
    );
    expect(issues.map((i) => i.actual)).toEqual([500000]);
  });

  it('sorts the targets of one rule, however the requests came', () => {
    const script = (name: string) => e({ url: `http://app.test/${name}.js`, resourceType: 'script', transferBytes: 400000, cacheControl: 'x' });
    const targets = (names: string[]) => auditRequests(names.map(script), opts).map((i) => i.target);
    const sorted = ['large-js /a.js', 'large-js /b.js', 'large-js /c.js'];
    expect([targets(['c', 'a', 'b']), targets(['b', 'c', 'a']), targets(['a', 'b', 'c']), targets(['c', 'b', 'a'])]).toEqual([sorted, sorted, sorted, sorted]);
  });

  it('orders by PERF_AUDITS, then by target', () => {
    const log = [
      e({ url: 'http://app.test/api/z', ms: 2000 }),
      e({ url: 'http://app.test/b.js', resourceType: 'script', transferBytes: 400000, cacheControl: 'x' }),
      e({ url: 'http://app.test/a.js', resourceType: 'script', transferBytes: 400000, cacheControl: 'x' }),
      e({ url: 'http://app.test/raw.json', bodyBytes: 20000, contentType: 'application/json' }),
    ];
    expect(auditRequests(log, opts).map((i) => i.target)).toEqual(['uncompressed-text /raw.json', 'large-js /a.js', 'large-js /b.js', 'slow-api GET /api/z']);
  });

  it('skips an entry whose URL cannot be read, and an entry with none of the fields an audit needs', () => {
    expect(auditRequests([e({ url: 'not a url', resourceType: 'script', transferBytes: 400000 }), e()], opts)).toEqual([]);
  });

  // one log that every rule fires on
  const everything = [
    e({ url: 'http://app.test/raw.json', bodyBytes: 20000, contentType: 'application/json', transferBytes: 20000 }),
    e({ url: 'http://app.test/big.js', resourceType: 'script', transferBytes: 400000, renderBlocking: true }),
    e({ url: 'http://app.test/api/slow', resourceType: 'xhr', ms: 5000, transferBytes: 3_000_000 }),
  ];
  const ids = (devServer: boolean) => auditRequests(everything, { ...opts, devServer }).map((i) => i.ruleId);

  it('fires every rule of the log with the build audits on (positive control for the dev server test)', () => {
    expect(ids(false)).toEqual(['uncompressed-text', 'no-cache-static', 'large-js', 'heavy-page', 'slow-api', 'render-blocking']);
  });

  it('with devServer the build audits are silent and slow-api still reports', () => {
    expect(ids(true)).toEqual(['slow-api']);
  });
});
