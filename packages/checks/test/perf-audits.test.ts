import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { fingerprint, redactText, type RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF, DEV_SERVER_SKIPPED, PERF_AUDITS, type PerfRuleId } from '@smokejumper/spec';
import { auditBudgets, auditImages, auditRequests, auditUnusedJs, slowLoadIssue, unusedBytes, type ImageSample } from '../src/perf-audits';

const e = (over: Partial<RequestLogEntry> = {}): RequestLogEntry => ({
  method: 'GET',
  url: 'http://app.test/x',
  status: 200,
  resourceType: 'fetch',
  phase: 'load',
  ...over,
});
const opts = { origin: 'http://app.test', apiOrigins: ['http://api.test'], devServer: false, thresholds: DEFAULT_PERF, longRequests: [] as string[] };

/** The rule ids one rule gave: a script row also meets `no-cache-static` and the like, which is not what the row is about. */
const only = (rule: PerfRuleId, log: RequestLogEntry[]): string[] =>
  auditRequests(log, opts)
    .map((i) => i.ruleId)
    .filter((id) => id === rule);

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

describe('unusedBytes', () => {
  it('applies ranges in the order given, a later one overwriting an earlier one', () => {
    // the top-level function covers the file, a nested function that never ran is carved out of it
    expect(unusedBytes(100, [{ ranges: [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 20, endOffset: 60, count: 0 }] }])).toBe(40);
    // a later function can mark an earlier unused span used again
    expect(unusedBytes(100, [{ ranges: [{ startOffset: 0, endOffset: 100, count: 0 }] }, { ranges: [{ startOffset: 10, endOffset: 30, count: 2 }] }])).toBe(80);
  });

  it('counts offsets that no range covers as unused', () => {
    expect(unusedBytes(50, [])).toBe(50);
    expect(unusedBytes(0, [])).toBe(0);
    expect(unusedBytes(100, [{ ranges: [{ startOffset: 0, endOffset: 30, count: 1 }] }])).toBe(70);
  });

  it('ignores the part of a range past the end of the source', () => {
    expect(unusedBytes(10, [{ ranges: [{ startOffset: 5, endOffset: 500, count: 1 }] }])).toBe(5);
  });
});

describe('auditUnusedJs', () => {
  const script = (sourceLength: number, unused: number, url = 'http://app.test/_next/static/chunks/app.js') => ({ url, sourceLength, unused });
  const fired = (sourceLength: number, unused: number): string[] =>
    auditUnusedJs([script(sourceLength, unused)], { origin: opts.origin, thresholds: DEFAULT_PERF }).map((i) => i.ruleId);

  it.each<[string, number, number]>([
    ['66.7 percent and 390.6 KB unused', 600_000, 400_000],
    ['one unused byte past 60 percent of a file over 250 KB unused', 426_668, 256_001],
    ['one unused byte past the 250 KB floor of a mostly unused file', 300_000, 256_001],
  ])('fires on %s', (_name, sourceLength, unused) => {
    expect(fired(sourceLength, unused)).toEqual(['unused-js']);
  });

  it.each<[string, number, number]>([
    ['the measured Next chunk: 67 percent but 150.4 KB unused', 229_281, 153_992],
    ['exactly 60 percent', 1_000_000, 600_000],
    ['one byte under 60 percent of a file over 250 KB unused', 426_668, 256_000],
    ['exactly the 250 KB floor of a mostly unused file', 300_000, 256_000],
    ['a fully used file', 600_000, 0],
    ['an empty file', 0, 0],
  ])('does not fire on %s', (_name, sourceLength, unused) => {
    expect(fired(sourceLength, unused)).toEqual([]);
  });

  it('reports the percent, the limit and the sizes of the script', () => {
    const [issue] = auditUnusedJs([script(600_000, 400_000, 'http://app.test/js/app.js?v=2')], { origin: opts.origin, thresholds: DEFAULT_PERF });
    expect(issue).toEqual({
      ruleId: 'unused-js',
      severity: 'low',
      target: 'unused-js /js/app.js?v=2',
      message: '/js/app.js?v=2 is 67% unused on this page (390.6 KB of 585.9 KB)',
      actual: 67,
      threshold: 60,
      unit: 'percent',
      url: 'http://app.test/js/app.js?v=2',
      path: '/js/app.js?v=2',
    });
  });

  it('names the host of a script from another origin, as the other audits do', () => {
    const [issue] = auditUnusedJs([script(600_000, 400_000, 'http://cdn.test/v.js')], { origin: opts.origin, thresholds: DEFAULT_PERF });
    expect(issue).toMatchObject({ target: 'unused-js cdn.test/v.js', path: '/v.js' });
  });

  it('moves with the configured percent and floor', () => {
    const at = (over: Partial<typeof DEFAULT_PERF>) =>
      auditUnusedJs([script(1_000_000, 600_000)], { origin: opts.origin, thresholds: { ...DEFAULT_PERF, ...over } }).map((i) => i.ruleId);
    expect([at({ unusedJsPercent: 59 }), at({ unusedJsPercent: 60 }), at({ unusedJsPercent: 59, unusedJsMinKb: 585 }), at({ unusedJsPercent: 59, unusedJsMinKb: 586 })]).toEqual([
      ['unused-js'],
      [],
      ['unused-js'],
      [],
    ]);
  });

  it('gives one issue for a script loaded twice, the one with more unused', () => {
    const issues = auditUnusedJs([script(600_000, 400_000), script(600_000, 500_000)], { origin: opts.origin, thresholds: DEFAULT_PERF });
    expect(issues.map((i) => i.actual)).toEqual([83]);
  });

  it('skips a url it cannot read', () => {
    expect(auditUnusedJs([script(600_000, 400_000, 'not a url')], { origin: opts.origin, thresholds: DEFAULT_PERF })).toEqual([]);
  });
});

describe('auditImages', () => {
  const PHOTO = 'http://app.test/photo.bmp';
  const photoEntry = (over: Partial<RequestLogEntry> = {}): RequestLogEntry =>
    e({ url: PHOTO, resourceType: 'image', bodyBytes: 360_054, contentType: 'image/bmp', ...over });
  const img = (over: Partial<ImageSample> = {}): ImageSample => ({
    src: PHOTO,
    naturalWidth: 400,
    naturalHeight: 300,
    renderedWidth: 100,
    renderedHeight: 75,
    top: 10,
    lazy: false,
    selector: 'main > img',
    ...over,
  });
  const imageOpts = { origin: opts.origin, viewportHeight: 900, devicePixelRatio: 1, thresholds: DEFAULT_PERF };
  const ids = (image: ImageSample, log: RequestLogEntry[] = [photoEntry()], over: Partial<typeof imageOpts> = {}): string[] =>
    auditImages([image], log, { ...imageOpts, ...over }).map((i) => i.ruleId);

  it.each<[string, ImageSample, RequestLogEntry[], Partial<typeof imageOpts>, string[]]>([
    ['400x300 shown at 100x75 (16 times the pixels)', img(), [photoEntry()], {}, ['oversized-image']],
    ['200x200 shown at 100x100 (exactly 4 times)', img({ naturalWidth: 200, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100 }), [photoEntry()], {}, []],
    ['201x200 shown at 100x100 (just over 4 times)', img({ naturalWidth: 201, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100 }), [photoEntry()], {}, ['oversized-image']],
    ['a body of exactly 50 KB', img(), [photoEntry({ bodyBytes: 51_200 })], {}, []],
    ['a body of 50 KB and one byte', img(), [photoEntry({ bodyBytes: 51_201 })], {}, ['oversized-image']],
    ['a device pixel ratio of 2 (the image is needed at 4 times the pixels)', img(), [photoEntry()], { devicePixelRatio: 2 }, []],
  ])('oversized-image: %s', (_name, image, log, over, expected) => {
    expect(ids(image, log, over)).toEqual(expected);
  });

  it.each<[string, ImageSample, RequestLogEntry[], string[]]>([
    ['exactly two viewport heights down', img({ renderedWidth: 400, renderedHeight: 300, top: 1800 }), [photoEntry()], []],
    ['one pixel past two viewport heights', img({ renderedWidth: 400, renderedHeight: 300, top: 1801 }), [photoEntry()], ['lazy-offscreen']],
    ['far down with loading="lazy"', img({ renderedWidth: 400, renderedHeight: 300, top: 5000, lazy: true }), [photoEntry()], []],
    ['far down with a body of exactly 10 KB', img({ renderedWidth: 400, renderedHeight: 300, top: 5000 }), [photoEntry({ bodyBytes: 10_240 })], []],
    ['far down with a body of 10 KB and one byte', img({ renderedWidth: 400, renderedHeight: 300, top: 5000 }), [photoEntry({ bodyBytes: 10_241 })], ['lazy-offscreen']],
  ])('lazy-offscreen: %s', (_name, image, log, expected) => {
    expect(ids(image, log)).toEqual(expected);
  });

  it('gives both rules for a large image shown small far down the page, oversized-image first', () => {
    expect(ids(img({ top: 5000 }))).toEqual(['oversized-image', 'lazy-offscreen']);
  });

  it.each<[string, ImageSample, RequestLogEntry[]]>([
    ['a data: source', img({ src: 'data:image/png;base64,AAAA', top: 5000 }), [photoEntry()]],
    ['a blob: source with a log entry', img({ src: 'blob:http://app.test/0b0b', top: 5000 }), [photoEntry({ url: 'blob:http://app.test/0b0b' })]],
    ['a data: source with a log entry', img({ src: 'data:image/png;base64,AAAA', top: 5000 }), [photoEntry({ url: 'data:image/png;base64,AAAA' })]],
    ['a source that is not a url', img({ src: 'not a url', top: 5000 }), [photoEntry({ url: 'not a url' })]],
    ['no log entry for the source', img({ top: 5000 }), []],
    ['a log entry for another url', img({ top: 5000 }), [photoEntry({ url: 'http://app.test/other.bmp' })]],
    ['a 404 answer', img({ top: 5000 }), [photoEntry({ status: 404 })]],
    ['a 3xx answer', img({ top: 5000 }), [photoEntry({ status: 304 })]],
    ['a log entry that never finished', img({ top: 5000 }), [photoEntry({ status: undefined })]],
    ['an SVG', img({ top: 5000 }), [photoEntry({ contentType: 'image/svg+xml' })]],
    ['an SVG with a charset', img({ top: 5000 }), [photoEntry({ contentType: 'image/svg+xml; charset=utf-8' })]],
    ['a rendered size of 0x0', img({ renderedWidth: 0, renderedHeight: 0 }), [photoEntry()]],
    ['a natural width of 0 (a broken image)', img({ naturalWidth: 0, top: 5000 }), [photoEntry()]],
  ])('reports nothing for %s', (_name, image, log) => {
    expect(auditImages([image], log, imageOpts)).toEqual([]);
  });

  it('reads an image whose log entry has no body size or content type as no issue', () => {
    expect(ids(img({ top: 5000 }), [e({ url: PHOTO, resourceType: 'image' })])).toEqual([]);
  });

  it('audits an image whose response had no content-type header, as a raster image', () => {
    expect(ids(img({ top: 5000 }), [photoEntry({ contentType: undefined })])).toEqual(['oversized-image', 'lazy-offscreen']);
  });

  it('joins the image to the log by the redacted source', () => {
    const secret = 'http://app.test/photo.bmp?token=abcdef0123456789abcdef0123456789';
    const logged = redactText(secret);
    expect(logged).not.toBe(secret);
    expect(ids(img({ src: secret }), [photoEntry({ url: logged })])).toEqual(['oversized-image']);
    // positive control: the unredacted url is not what the log holds
    expect(ids(img({ src: secret }), [photoEntry({ url: secret })])).toEqual([]);
  });

  it('describes the oversized image with its selector, ratio and size', () => {
    const [issue] = auditImages([img()], [photoEntry()], imageOpts);
    expect(issue).toEqual({
      ruleId: 'oversized-image',
      severity: 'low',
      target: 'oversized-image /photo.bmp',
      message: 'Image /photo.bmp is 400x300 but shown at 100x75 (16.0 times the pixels needed), 351.6 KB',
      actual: 16,
      threshold: 4,
      unit: 'ratio',
      url: PHOTO,
      path: '/photo.bmp',
      selector: 'main > img',
    });
  });

  it('rounds the ratio to one decimal', () => {
    const [issue] = auditImages([img({ naturalWidth: 201, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100 })], [photoEntry()], imageOpts);
    expect(issue).toMatchObject({ actual: 4, message: expect.stringContaining('(4.0 times the pixels needed)') });
    const [other] = auditImages([img({ naturalWidth: 230, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100 })], [photoEntry()], imageOpts);
    expect(other).toMatchObject({ actual: 4.6 });
  });

  it('describes the lazy-offscreen image with its distance, the limit and the selector', () => {
    const [issue] = auditImages([img({ renderedWidth: 400, renderedHeight: 300, top: 4012.4, selector: 'footer img' })], [photoEntry()], imageOpts);
    expect(issue).toEqual({
      ruleId: 'lazy-offscreen',
      severity: 'info',
      target: 'lazy-offscreen /photo.bmp',
      message: 'Image /photo.bmp starts 4012 px down the page and has no loading="lazy"',
      actual: 4012,
      threshold: 1800,
      unit: 'px',
      url: PHOTO,
      path: '/photo.bmp',
      selector: 'footer img',
    });
  });

  it('names the host of an image from another origin', () => {
    const cdn = 'http://cdn.test/photo.bmp';
    const [issue] = auditImages([img({ src: cdn })], [photoEntry({ url: cdn })], imageOpts);
    expect(issue).toMatchObject({ target: 'oversized-image cdn.test/photo.bmp', path: '/photo.bmp' });
  });

  it('moves with the configured thresholds', () => {
    const at = (over: Partial<typeof DEFAULT_PERF>) => ids(img({ top: 5000 }), [photoEntry()], { thresholds: { ...DEFAULT_PERF, ...over } });
    expect(at({ oversizedImageRatio: 16 })).toEqual(['lazy-offscreen']);
    expect(at({ oversizedImageMinKb: 352 })).toEqual(['lazy-offscreen']);
    expect(at({ lazyImageMinKb: 352 })).toEqual(['oversized-image']);
  });

  it('gives one issue for an image shown twice, the larger ratio, and keeps the order by target', () => {
    const second = 'http://app.test/a.bmp';
    const issues = auditImages(
      [img({ selector: 'a' }), img({ selector: 'b', renderedWidth: 50, renderedHeight: 37 }), img({ src: second })],
      [photoEntry(), photoEntry({ url: second })],
      imageOpts,
    );
    expect(issues.map((i) => [i.target, i.selector])).toEqual([
      ['oversized-image /a.bmp', 'main > img'],
      ['oversized-image /photo.bmp', 'b'],
    ]);
  });

  test.prop(
    [
      fc.record({
        src: fc.constantFrom(PHOTO, 'data:image/png;base64,AAAA', 'blob:http://app.test/x'),
        naturalWidth: fc.integer({ min: 0, max: 5000 }),
        naturalHeight: fc.integer({ min: 0, max: 5000 }),
        renderedWidth: fc.integer({ min: 0, max: 2000 }),
        renderedHeight: fc.integer({ min: 0, max: 2000 }),
        top: fc.integer({ min: 0, max: 100_000 }),
        lazy: fc.boolean(),
        selector: fc.constant('img'),
      }),
    ],
    { numRuns: 300 },
  )('an image with no log entry never gives an issue', (image) => {
    expect(auditImages([image], [], imageOpts)).toEqual([]);
  });
});

describe('auditBudgets', () => {
  const m = { lcpMs: 2500, cls: 0.1, transferBytes: 1500 * 1024, requests: 80 };
  const b = { lcpMs: 2500, cls: 0.1, transferKb: 1500, requests: 80 };

  it('is silent at each budget and fires just over it', () => {
    expect(auditBudgets(b, m)).toEqual([]);
    expect(
      auditBudgets(b, { lcpMs: 2500.6, cls: 0.1001, transferBytes: 1500 * 1024 + 1, requests: 81 }).map((i) => [i.ruleId, i.target, i.severity, i.threshold]),
    ).toEqual([
      ['budget-lcp', 'budget:lcpMs', 'medium', 2500],
      ['budget-cls', 'budget:cls', 'medium', 0.1],
      ['budget-transfer', 'budget:transferKb', 'medium', 1500 * 1024],
      ['budget-requests', 'budget:requests', 'medium', 80],
    ]);
  });

  it('checks only the budgets that are set, and never a null LCP', () => {
    expect(auditBudgets({ requests: 1 }, { ...m, lcpMs: 99999 }).map((i) => i.ruleId)).toEqual(['budget-requests']);
    expect(auditBudgets({ lcpMs: 1 }, { ...m, lcpMs: null })).toEqual([]);
    expect(auditBudgets({}, m)).toEqual([]);
  });

  it('compares the LCP rounded to a whole millisecond, as the report shows it', () => {
    expect(auditBudgets({ lcpMs: 2500 }, { ...m, lcpMs: 2500.4 })).toEqual([]);
    expect(auditBudgets({ lcpMs: 2500 }, { ...m, lcpMs: 2500.5 }).map((i) => i.ruleId)).toEqual(['budget-lcp']);
  });

  it('cls: 0 fires on any shift, and requests: 1 fires at 2 and not at 1', () => {
    expect(auditBudgets({ cls: 0 }, { ...m, cls: 0 })).toEqual([]);
    expect(auditBudgets({ cls: 0 }, { ...m, cls: 0.0001 }).map((i) => i.ruleId)).toEqual(['budget-cls']);
    expect(auditBudgets({ requests: 1 }, { ...m, requests: 1 })).toEqual([]);
    expect(auditBudgets({ requests: 1 }, { ...m, requests: 2 }).map((i) => i.ruleId)).toEqual(['budget-requests']);
  });

  it('words each message with the measured value, the budget and the unit, and records actual, threshold and unit', () => {
    const issues = auditBudgets(b, { lcpMs: 3120.4, cls: 0.123456, transferBytes: 2048 * 1024 + 512, requests: 95 });
    expect(issues.map((i) => i.message)).toEqual([
      'LCP 3120 ms is over the budget of 2500 ms',
      'CLS 0.1235 is over the budget of 0.1',
      'The page transfers 2048.5 KB, over the budget of 1500 KB',
      'The page makes 95 requests, over the budget of 80',
    ]);
    expect(issues.map((i) => [i.actual, i.unit])).toEqual([
      [3120, 'ms'],
      [0.123456, 'score'],
      [2048 * 1024 + 512, 'bytes'],
      [95, 'count'],
    ]);
    // a budget finding has no resource, so no url, path or selector
    expect(issues.map((i) => [i.url, i.path, i.selector])).toEqual([[undefined, undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined]]);
  });

  it('trims a whole CLS to no trailing decimals', () => {
    expect(auditBudgets({ cls: 0.1 }, { ...m, cls: 0.5 })[0]?.message).toBe('CLS 0.5 is over the budget of 0.1');
  });
});

describe('auditRequests properties', () => {
  const urls = ['http://app.test/a.js', 'http://app.test/api/x', 'http://api.test/y', 'http://other.test/z', 'http://app.test/img.png'];
  const entry = fc.record(
    {
      method: fc.constantFrom('GET', 'POST'),
      url: fc.constantFrom(...urls),
      status: fc.integer({ min: 100, max: 599 }),
      resourceType: fc.constantFrom('script', 'stylesheet', 'image', 'font', 'media', 'fetch', 'xhr', 'document', 'websocket', 'eventsource'),
      phase: fc.constant('load'),
      failure: fc.constant('net::ERR_FAILED'),
      ms: fc.integer({ min: 0, max: 60_000 }),
      pendingMs: fc.integer({ min: 0, max: 60_000 }),
      transferBytes: fc.integer({ min: 0, max: 5_000_000 }),
      bodyBytes: fc.integer({ min: 0, max: 5_000_000 }),
      contentType: fc.constantFrom('application/json', 'text/css', 'image/png', 'text/event-stream'),
      contentEncoding: fc.constantFrom('', 'gzip', 'identity'),
      cacheControl: fc.constantFrom('', 'no-store', 'max-age=600'),
      fromCache: fc.boolean(),
      renderBlocking: fc.boolean(),
    },
    { requiredKeys: ['method', 'url', 'resourceType', 'phase'] },
  );

  test.prop([fc.array(entry, { maxLength: 12 })], { numRuns: 300 })('with devServer no issue is of a rule in DEV_SERVER_SKIPPED', (log) => {
    const skipped: readonly string[] = DEV_SERVER_SKIPPED;
    const ruleIds = auditRequests(log, { ...opts, devServer: true }).map((i) => i.ruleId);
    expect(ruleIds.filter((id) => skipped.includes(id))).toEqual([]);
  });

  const neverCounted: Array<(e: RequestLogEntry) => RequestLogEntry> = [
    (x) => ({ ...x, failure: 'net::ERR_FAILED' }),
    (x) => ({ ...x, resourceType: 'media' }),
    (x) => ({ ...x, resourceType: 'websocket' }),
    (x) => ({ ...x, resourceType: 'eventsource' }),
    (x) => ({ ...x, contentType: 'text/event-stream' }),
  ];

  test.prop([fc.array(fc.tuple(entry, fc.constantFrom(...neverCounted)), { maxLength: 12 })], { numRuns: 300 })(
    'slow-request never reads a failed request, media, a stream or a path of perf.longRequests, finished or not',
    (pairs) => {
      const log = pairs.map(([x, never]) => never(x));
      expect(auditRequests(log, opts).filter((i) => i.ruleId === 'slow-request')).toEqual([]);
    },
  );

  test.prop([fc.array(entry, { maxLength: 12 })], { numRuns: 300 })('slow-request reads nothing when perf.longRequests lists every path', (log) => {
    expect(auditRequests(log, { ...opts, longRequests: ['/**'] }).filter((i) => i.ruleId === 'slow-request')).toEqual([]);
  });

  test.prop([fc.array(entry, { maxLength: 12 }), fc.boolean()], { numRuns: 300 })(
    'slow-request gates only for a finished own-origin request over the fail limit, and a pending one only warns',
    (log, devServer) => {
      const issues = auditRequests(log, { ...opts, devServer }).filter((i) => i.ruleId === 'slow-request');
      for (const issue of issues) {
        expect(issue.target.startsWith(`slow-request ${issue.band} `)).toBe(true);
        if (issue.pending) expect([issue.band, issue.gates, issue.severity]).toEqual(['warn', undefined, 'medium']);
        if (issue.gates) {
          expect([issue.band, issue.severity, issue.pending]).toEqual(['fail', 'high', undefined]);
          expect(issue.actual).toBeGreaterThan(opts.thresholds.slowFailMs);
          expect([opts.origin, ...opts.apiOrigins]).toContain(new URL(issue.url as string).origin);
        } else {
          expect(issue.band).toBe('warn');
        }
      }
    },
  );

  test.prop([fc.array(entry, { maxLength: 12 }), fc.boolean()], { numRuns: 300 })('issues are unique by rule and target and ordered by PERF_AUDITS', (log, devServer) => {
    const issues = auditRequests(log, { ...opts, devServer });
    const keys = issues.map((i) => `${i.ruleId} ${i.target}`);
    expect(new Set(keys).size).toBe(keys.length);
    const order = issues.map((i) => (PERF_AUDITS as readonly string[]).indexOf(i.ruleId));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});
