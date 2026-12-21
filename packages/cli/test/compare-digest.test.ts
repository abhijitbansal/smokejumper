import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { recordOf } from '../src/compare/record';
import { pageOf } from './analyze-fixture';
import { overflow, reportOn } from './compare-world';

/** A perf finding shaped as the perf check writes it: `details` has the url and band, never the method; the message starts with it. */
const perfFinding = (message: string, details: Record<string, unknown>) => overflow(1, { source: 'perf', route: '/a', message, details: { actual: 1, threshold: 1, unit: 'ms', devServer: false, ...details } });

const measuredOf = (report: Report): Array<string | null> => recordOf(report).findings.map((f) => f.measured);

describe('what a perf finding measured: the method, the host (relative to the run) and the path, so that another request is another problem', () => {
  it.each([
    ['a GET request of the app: method and path, no query', 'GET /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a?ms=7000' }, 'GET /api/a'],
    ['a POST to the same path is another request', 'POST /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a' }, 'POST /api/a'],
    ['another host names itself', 'GET api.other.test/api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'https://api.other.test/api/a' }, 'GET api.other.test/api/a'],
    ['the page itself', 'Page took 12.0 s to load (over 10 s)', { ruleId: 'slow-load', band: 'fail' }, ''],
    ['a finding that is not banded and is not slow-api', 'The page transfers 4000.0 KB', { ruleId: 'heavy-page', url: 'http://localhost:3000/a' }, null],
    ['slow-api is the lowest band of a request: it measures the same way, with no band', 'GET /api/a?page=2 took 1500 ms (over 1000 ms)', { ruleId: 'slow-api', url: 'http://localhost:3000/api/a?page=2' }, 'GET /api/a'],
  ])('%s', (_name, message, details, measured) => {
    expect(measuredOf(reportOn({ day: 1, findings: [perfFinding(message, details)] }))).toEqual([measured]);
  });

  it('the host is relative to the address of the run: a run of a preview host and a run of localhost measure the same request alike', () => {
    const local = reportOn({ day: 1, findings: [perfFinding('GET /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'http://localhost:3000/api/a' })] });
    const preview = reportOn({ day: 2, findings: [perfFinding('GET /api/a took 7.0 s (over 5 s)', { ruleId: 'slow-request', band: 'warn', url: 'https://preview.example.com/api/a' })] });
    preview.run = { ...preview.run, baseURL: 'https://preview.example.com' };
    expect([measuredOf(local), measuredOf(preview)]).toEqual([['GET /api/a'], ['GET /api/a']]);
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
