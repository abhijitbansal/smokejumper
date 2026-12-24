import { describe, expect, it } from 'vitest';
import type { Anomaly, Finding } from '@smokejumper/core';
import { codeRepeatOf } from '../src/analyze/repeats';
import { gatingFinding } from './review-shared';

// Which anomaly only says again what a code check of the run says: it is kept, and the ingest names the check. One that
// says more, or names another request, another page or another fault, is no repeat.

const code = (source: string, message: string, over: Partial<Finding> = {}): Finding => ({
  ...gatingFinding(),
  source: source as Finding['source'],
  route: '/cart',
  url: 'http://localhost:3100/cart',
  viewports: [375, 1440],
  gating: false,
  status: 'new',
  message,
  ...over,
});

const anomaly = (title: string, evidence: string, over: Partial<Anomaly> = {}): Anomaly => ({
  route: '/cart',
  kind: 'other',
  severity: 'medium',
  confidence: 'high',
  title,
  evidence,
  cause: 'c',
  suggestion: 's',
  cites: ['F1'],
  ...over,
});

const HERE = 'http://localhost:3100';
const call = (url: string) => ({ request: { method: 'GET', url } });
const audit = (ruleId: string, url: string) => ({ details: { ruleId, url, actual: 1, threshold: 0, unit: 'bytes' } });

const TWICE = code('duplicate-requests', 'GET /api/me was requested 2 times within 120 ms', call(`${HERE}/api/me`));
const FAILED = code('failed-requests', 'GET /img/logo.png returned 404 (image)', call(`${HERE}/img/logo.png`));
const OTHER_SITE = code('failed-requests', 'Cross-origin script failed: net::ERR_NAME_NOT_RESOLVED', call('https://cdn.example.test/lib.js'));
const UNCACHED = code('perf', '/app.3f2a.js has no Cache-Control header', audit('no-cache-static', `${HERE}/app.3f2a.js`));
const PLAIN = code('perf', '/data.json was sent without compression', audit('uncompressed-text', `${HERE}/data.json`));
const SLOW = code('perf', 'GET /api/cart took 4100 ms (over 1000 ms)', audit('slow-api', `${HERE}/api/cart`));
const PRICE = code('duplicate-requests', 'GET /api/price?id=1 was requested 2 times within 4 ms', call(`${HERE}/api/price?id=1`));

describe('an anomaly repeats a code check when it says only that', () => {
  it.each<[string, Anomaly, Finding]>([
    ['a call made twice', anomaly('The profile is asked twice', 'GET /api/me is sent twice in one page load.', { kind: 'cache-miss' }), TWICE],
    ['a failed picture, by its whole address', anomaly('The logo answers 404', 'http://localhost:3100/img/logo.png answers 404.'), FAILED],
    ['a failed picture, by its file name', anomaly('The logo picture is broken', 'logo.png is not found (requests/cart@1440.json).'), FAILED],
    ['a failed file of another site', anomaly('A script of another site fails to load', 'https://cdn.example.test/lib.js fails.'), OTHER_SITE],
    ['a file with no cache header', anomaly('A script has no Cache-Control', '/app.3f2a.js is sent with no Cache-Control.', { kind: 'cache-miss' }), UNCACHED],
    ['a text sent without compression', anomaly('The data file is not compressed', '/data.json weighs 212 KB.', { kind: 'over-fetch' }), PLAIN],
    ['a slow call', anomaly('The cart call takes 4 seconds', 'GET /api/cart took 4100 ms.'), SLOW],
  ])('%s', (_name, said, check) => {
    expect(codeRepeatOf(said, [check])).toBe(check);
  });

  it.each<[string, Anomaly, Finding]>([
    ['another request', anomaly('The plans are asked twice', 'GET /api/plans is sent twice.'), TWICE],
    ['a second request beside it', anomaly('The profile is asked twice', 'GET /api/me and GET /api/plans are each sent twice.'), TWICE],
    ['a request the text does not name', anomaly('One call is made twice', 'A call of the page is sent twice.'), TWICE],
    ['another page', anomaly('The profile is asked twice', '/api/me twice.', { route: '/home' }), TWICE],
    ['a width the check did not see', anomaly('The profile is asked twice', '/api/me twice.', { viewport: 768 }), TWICE],
    ['another fault of the same request', anomaly('The profile call is slow', '/api/me takes 900 ms.'), TWICE],
    ['two faults in one title', anomaly('The profile is asked twice and never cached', '/api/me twice.'), TWICE],
    ['a regression, which says it got worse', anomaly('The profile is asked twice', '/api/me twice.', { kind: 'regression' }), TWICE],
    ['many calls of one path with other ids, which no check counts', anomaly('One price call per product', '/api/price is called 24 times.', { kind: 'n-plus-one' }), PRICE],
    ['the same path with another query', anomaly('The price is asked twice', '/api/price?id=2 twice.'), PRICE],
    ['a file of the same name on another host', anomaly('A script of another site fails to load', 'https://other.example.test/lib.js fails.'), OTHER_SITE],
    ['a check that carries no request', anomaly('The profile is asked twice', '/api/me twice.'), code('duplicate-requests', 'GET /api/me was requested 2 times within 9 ms', { request: undefined })],
    ['a suppressed check, which the report does not show as a fault', anomaly('The profile is asked twice', '/api/me twice.'), { ...TWICE, status: 'suppressed' }],
    ['a check of the baseline, which the report does not show as new', anomaly('The profile is asked twice', '/api/me twice.'), { ...TWICE, status: 'baseline' }],
    ['something said to be missing, which need not be a failed request', anomaly('The logo is missing from the header', 'logo.png is not drawn.'), FAILED],
  ])('not %s', (_name, said, check) => {
    expect(codeRepeatOf(said, [check])).toBeUndefined();
  });
});
