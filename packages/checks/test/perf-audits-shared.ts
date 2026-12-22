import { type RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF, type PerfRuleId } from '@smokejumper/spec';
import { auditRequests } from '../src/perf-audits';

export const e = (over: Partial<RequestLogEntry> = {}): RequestLogEntry => ({
  method: 'GET',
  url: 'http://app.test/x',
  status: 200,
  resourceType: 'fetch',
  phase: 'load',
  ...over,
});

export const opts = { origin: 'http://app.test', apiOrigins: ['http://api.test'], devServer: false, thresholds: DEFAULT_PERF, longRequests: [] as string[] };

/** The rule ids one rule gave: a script row also meets `no-cache-static` and the like, which is not what the row is about. */
export const only = (rule: PerfRuleId, log: RequestLogEntry[]): string[] =>
  auditRequests(log, opts)
    .map((i) => i.ruleId)
    .filter((id) => id === rule);
