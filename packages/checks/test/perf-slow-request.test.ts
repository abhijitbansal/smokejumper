import { describe, expect, it } from 'vitest';
import type { CheckContext, PerfContext, RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF } from '@smokejumper/spec';
import { perf } from '../src/index';

// The check reads only the request log and its own context here: no page is needed, `collect` is never called.
function evaluate(log: RequestLogEntry[], ctx: { perf?: PerfContext; devServer?: boolean } = {}) {
  const context = {
    route: '/',
    url: 'http://app.test/',
    origin: 'http://app.test',
    suppressions: [],
    devServer: ctx.devServer ?? false,
    requests: () => log,
    ...(ctx.perf ? { perf: ctx.perf } : {}),
  } as unknown as CheckContext;
  return perf.create(context).evaluate();
}

const fetched = (extra: Partial<RequestLogEntry>): RequestLogEntry => ({
  method: 'GET', url: 'http://app.test/api/x?v=1', resourceType: 'fetch', phase: 'load', ...extra,
});

describe('perf check: slow-request findings', () => {
  it('a finished request over the fail limit is a high finding whose details name the band and the measure', async () => {
    const [finding] = await evaluate([fetched({ status: 200, ms: 12000 })]);
    expect(finding).toMatchObject({
      checkId: 'perf', severity: 'high', target: 'slow-request fail GET /api/x', message: 'GET /api/x took 12.0 s (over 10 s)',
    });
    expect(finding?.details).toEqual({
      ruleId: 'slow-request', actual: 12000, threshold: 10000, unit: 'ms', url: 'http://app.test/api/x?v=1', band: 'fail', devServer: false,
    });
  });

  it('a request still open has band warn and pending true in its details, and no pending key on a finished one', async () => {
    const findings = await evaluate([fetched({ pendingMs: 11200 }), fetched({ url: 'http://app.test/api/y', status: 200, ms: 6000 })]);
    expect(findings.map((f) => [f.target, f.details])).toEqual([
      ['slow-request warn GET /api/x', { ruleId: 'slow-request', actual: 11200, threshold: 10000, unit: 'ms', url: 'http://app.test/api/x?v=1', band: 'warn', pending: true, devServer: false }],
      ['slow-request warn GET /api/y', { ruleId: 'slow-request', actual: 6000, threshold: 5000, unit: 'ms', url: 'http://app.test/api/y', band: 'warn', devServer: false }],
    ]);
  });

  it('the limits and the longRequests list come from the perf context of the pass', async () => {
    const log = [fetched({ status: 200, ms: 3500 }), fetched({ url: 'http://app.test/poll/1', status: 200, ms: 9000 })];
    const context: PerfContext = { thresholds: { ...DEFAULT_PERF, slowWarnMs: 3000, slowFailMs: 4000 }, widest: false, longRequests: ['/poll/**'] };
    const slowRequests = async (c?: PerfContext) =>
      (await evaluate(log, c ? { perf: c } : {})).filter((f) => f.details?.ruleId === 'slow-request').map((f) => f.target);
    expect(await slowRequests(context)).toEqual(['slow-request warn GET /api/x']);
    // positive control: with no list the polled path is counted too, and against the default limits only it is over
    expect(await slowRequests()).toEqual(['slow-request warn GET /poll/1']);
  });

  it('a finding of another rule has no band and no pending key', async () => {
    const [finding] = await evaluate([fetched({ status: 200, ms: 2000 })]);
    expect(finding?.details).toEqual({ ruleId: 'slow-api', actual: 2000, threshold: 1000, unit: 'ms', url: 'http://app.test/api/x?v=1', devServer: false });
  });
});
