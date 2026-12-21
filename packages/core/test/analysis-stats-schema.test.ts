// `analysisStats` in report.json (D318, D406): the items the scan flagged are read back whole, a report without them still
// parses, and a kind this version does not know does not make the report unreadable.
import { describe, expect, it } from 'vitest';
import { ReportSchema, type Report } from '../src/index';

const AT = '2026-12-21T10:00:00.000Z';

const report = (analysisStats: unknown): unknown => ({
  schemaVersion: 1,
  tool: { name: 'smokejumper', version: '0.4.0' },
  run: { id: '20261221-100000-a1b2', mode: 'crawl', startedAt: AT, durationMs: 1, baseURL: 'http://localhost:3000', devServer: false, judge: 'off' },
  summary: {
    exitCode: 0, pages: 0, findings: 0, gating: 0, new: 0, baseline: 0, suppressed: 0,
    flows: { passed: 0, healed: 0, failed: 0, skipped: 0 }, judgments: { pass: 0, fail: 0, unsure: 0, skipped: 0 },
    modelCalls: 0, costUsd: 0, budgetExhausted: false,
  },
  pages: [], findings: [], flows: [], judgments: [], newRoutes: [], warnings: [],
  analysisStats,
});

const item = { id: 'F1', kind: 'endpoint-new', route: '/a', viewport: 375, endpoint: 'GET /api/x', message: 'GET /api/x is new' };
const parsedStats = (analysisStats: unknown): Report['analysisStats'] => ReportSchema.parse(report(analysisStats)).analysisStats;

describe('ReportSchema analysisStats', () => {
  it.each([
    ['the items and the earlier run', { computedAt: AT, passes: 2, flags: 1, items: [item], comparedWith: 'pr-42/20261213-100000-a1b1' }],
    ['the reason nothing was compared', { computedAt: AT, passes: 2, flags: 0, items: [], compareNote: 'no earlier run to compare with' }],
    ['the count only, as 0.3 wrote it', { computedAt: AT, passes: 6, flags: 3 }],
    ['a kind this version does not know', { computedAt: AT, passes: 2, flags: 1, items: [{ ...item, kind: 'a-later-kind' }] }],
  ])('reads back %s', (_name, analysisStats) => {
    expect(parsedStats(analysisStats)).toEqual(analysisStats);
  });

  it('refuses an item without a message', () => {
    const { message: _omitted, ...bare } = item;
    expect(ReportSchema.safeParse(report({ computedAt: AT, passes: 2, flags: 1, items: [bare] })).success).toBe(false);
  });
});
