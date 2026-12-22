import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { SAME_ORIGIN } from '../../checks/src/security-audits';
import { recordOf } from '../src/compare/record';
import { pageOf } from './analyze-fixture';
import { overflow, reportOn } from './compare-world';

/** A perf finding shaped as the perf check writes it: `details` has the url and band, never the method; the message starts with it. */
const perfFinding = (message: string, details: Record<string, unknown>) => overflow(1, { source: 'perf', route: '/a', message, details: { actual: 1, threshold: 1, unit: 'ms', devServer: false, ...details } });

const measuredOf = (report: Report): Array<string | null> => recordOf(report).findings.map((f) => f.measured);

describe('what a perf finding measured: the method, the host (relative to the run) and the path, so that another request is another problem', () => {
  it.each([
    ['a GET request of the app: method and path, the names of the query kept and its values folded as a fingerprint folds them', 'GET /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a?ms=7000' }, 'GET /api/a?ms=*'],
    ['a request with no query has none', 'GET /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a' }, 'GET /api/a'],
    ['a uuid in the path is folded, as in a fingerprint', 'GET /api/orders/aaaaaaaa-1111-4111-8111-111111111111 took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/orders/aaaaaaaa-1111-4111-8111-111111111111' }, 'GET /api/orders/:hash'],
    ['a build hash in a file name is folded, as in a fingerprint', 'GET /_next/static/main-0a1b2c3d4e.js took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/_next/static/main-0a1b2c3d4e.js' }, 'GET /_next/static/main-:hash.js'],
    ['a method in lower case is kept as it is: patch is not PATCH', 'patch /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a' }, 'patch /api/a'],
    ['another host keeps its name, and its id and hash fold too', 'GET api.other.test/v1/ffffffffffff took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'https://api.other.test/v1/ffffffffffff' }, 'GET api.other.test/v1/:hash'],
    ['a POST to the same path is another request', 'POST /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a' }, 'POST /api/a'],
    ['another host names itself', 'GET api.other.test/api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'https://api.other.test/api/a' }, 'GET api.other.test/api/a'],
    ['the page itself', 'Page took 12.0 s to load (over 10 s)', { ruleId: 'slow-load', band: 'fail' }, ''],
    ['a finding that is not banded and is not slow-api', 'The page transfers 4000.0 KB', { ruleId: 'heavy-page', url: 'http://localhost:3000/a' }, null],
    ['slow-api is the lowest band of a request: it measures the same way, with no band', 'GET /api/a?page=2 took 1500 ms (over 1000 ms)', { ruleId: 'slow-api', url: 'http://localhost:3000/api/a?page=2' }, 'GET /api/a?page=*'],
  ])('%s', (_name, message, details, measured) => {
    expect(measuredOf(reportOn({ day: 1, findings: [perfFinding(message, details)] }))).toEqual([measured]);
  });

  it('two requests that differ only in the names of their query are two requests; the same name with another value is one', () => {
    const at = (day: number, query: string) =>
      measuredOf(reportOn({ day, findings: [perfFinding(`GET /api/data?${query} took 1500 ms (over 1000 ms)`, { ruleId: 'slow-api', url: `http://localhost:3000/api/data?${query}` })] }));
    expect(at(1, 'users=1')).not.toEqual(at(2, 'orders=1'));
    expect(at(1, 'users=1')).toEqual(at(2, 'users=2'));
  });

  it('the host is relative to the address of the run: a run of a preview host and a run of localhost measure the same request alike', () => {
    const local = reportOn({ day: 1, findings: [perfFinding('GET /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a' })] });
    const preview = reportOn({ day: 2, findings: [perfFinding('GET /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'https://preview.example.com/api/a' })] });
    preview.run = { ...preview.run, baseURL: 'https://preview.example.com' };
    expect([measuredOf(local), measuredOf(preview)]).toEqual([['GET /api/a'], ['GET /api/a']]);
  });
});

describe('R2: whether a finding is about another origin than the run, which is where apiOrigins counts', () => {
  const otherOriginOf = (f: ReturnType<typeof overflow>): boolean[] => recordOf(reportOn({ day: 1, findings: [f] })).findings.map((r) => r.otherOrigin);
  const request = (url: string) => ({ method: 'GET', url, status: 500 });

  it.each([
    ['a failed request to the own origin (request.url)', overflow(1, { source: 'failed-requests', request: request('http://localhost:3000/api/me') }), false],
    ['a failed request to another origin (request.url)', overflow(1, { source: 'failed-requests', request: request('https://api.other.test/me') }), true],
    ['a failed request to the same host on another port is another origin', overflow(1, { source: 'failed-requests', request: request('http://localhost:4000/me') }), true],
    ['a slow request of the own origin (details.url)', overflow(1, { source: 'perf', details: { ruleId: 'slow-request', url: 'http://localhost:3000/api/a' } }), false],
    ['a slow request of another origin (details.url)', overflow(1, { source: 'perf', details: { ruleId: 'slow-request', url: 'https://api.other.test/a' } }), true],
    ['a finding whose address does not parse: the origin is not known', overflow(1, { source: 'failed-requests', request: request('not a url') }), true],
    ['a finding with no address: the origin is not known', overflow(1, { source: 'perf', details: { ruleId: 'uncompressed-text' } }), true],
    // the list changes only whether an exception gates, never whether it is reported, so an exception that names no foreign script is the app's own
    ['an exception of the app: no script of another origin is named, so it is the own origin', overflow(1, { source: 'console', details: { count: 1, phase: 'load' } }), false],
    ['a console error with the address of its own script', overflow(1, { source: 'console', details: { count: 1, phase: 'load', location: 'http://localhost:3000/app.js' } }), false],
    ['an exception from the script of another origin (details.scriptOrigin)', overflow(1, { source: 'console', details: { count: 1, phase: 'load', scriptOrigin: 'https://cdn.test' } }), true],
    // security findings carry no address: the host of a secret in a URL and of an open CORS header is `details.subject`, the page's own origin is `same-origin` there
    ['a secret in the address of a request to the own host (details.subject)', overflow(1, { source: 'security', details: { ruleId: 'secret-in-url', subject: 'localhost:3000' } }), false],
    ['a secret in the address of a request to another host', overflow(1, { source: 'security', details: { ruleId: 'secret-in-url', subject: 'api.other.test' } }), true],
    ['an open CORS header of the page itself', overflow(1, { source: 'security', details: { ruleId: 'open-cors', subject: SAME_ORIGIN } }), false],
    ['an open CORS header of another host', overflow(1, { source: 'security', details: { ruleId: 'open-cors', subject: 'api.other.test' } }), true],
    ['a cookie names no origin: not known', overflow(1, { source: 'security', details: { ruleId: 'cookie-flags', subject: 'session' } }), true],
    ['a server header names no origin: not known', overflow(1, { source: 'security', details: { ruleId: 'server-disclosure', subject: 'x-powered-by' } }), true],
  ])('%s', (_name, f, expected) => {
    expect(otherOriginOf(f)).toEqual([expected]);
  });
});

describe('how far a flow got, from its steps', () => {
  const flowOf = (status: Report['flows'][number]['status'], steps: Array<Report['flows'][number]['steps'][number]['status']>) => ({
    specId: 's',
    route: '/a',
    flowId: 'checkout',
    viewport: 375,
    status,
    attempts: 1,
    steps: steps.map((s, index) => ({ index, text: `step ${index}`, status: s })),
    modelCalls: 0,
    durationMs: 1,
  });
  const reached = (status: Report['flows'][number]['status'], steps: Array<Report['flows'][number]['steps'][number]['status']>) =>
    recordOf(reportOn({ day: 1, over: { flows: [flowOf(status, steps)] }, pages: [pageOf('/a', 375)] })).flows.map((f) => [f.finished, f.reached]);

  it.each([
    ['a passed flow ran to its end', 'passed', ['passed', 'passed', 'passed'], [[true, 3]]],
    ['a healed flow ran to its end', 'healed', ['passed', 'healed'], [[true, 2]]],
    ['a flow that failed at step 3 stopped there: it did not run to its end, and got 2 steps far', 'failed', ['passed', 'passed', 'failed'], [[false, 2]]],
    ['a flow that failed at step 1 got no step far, and is not finished', 'failed', ['failed'], [[false, 0]]],
    ['a flow that ended in error started and got no step far', 'error', [], [[false, 0]]],
    ['a flow skipped for the budget did not start', 'skipped-budget', ['skipped-budget'], [[false, null]]],
    ['a flow skipped for no model did not start', 'skipped-no-model', [], [[false, null]]],
  ] as const)('%s', (_name, status, steps, expected) => {
    expect(reached(status, [...steps])).toEqual(expected);
  });
});
