import { describe, expect, it } from 'vitest';
import { buildReport, type ReportMeta, type RunOutcome } from '../src/index';

const meta: ReportMeta = { toolVersion: '1.2.3', runId: 'r1', mode: 'crawl', baseURL: 'http://x', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };

type Raw = RunOutcome['findings'][number];
const missingHeader = (route: string, target: string): Raw => ({
  checkId: 'security', severity: 'low', gating: false, message: 'missing-headers: the document response has no Referrer-Policy header', target,
  details: { ruleId: 'missing-headers', subject: target, devServer: false }, route, url: `http://x${route}`, viewport: 1440, evidence: {},
});
const build = () =>
  buildReport(
    {
      pages: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-15T12:00:00.000Z', durationMs: 1, budgetExhausted: false,
      findings: [missingHeader('/b', 'referrer-policy'), missingHeader('/a', 'x-content-type-options'), missingHeader('/a', 'referrer-policy')],
    },
    meta,
    { baseline: null, specs: [] },
  );

describe('buildReport security findings', () => {
  it('keeps one row per fix across routes and a fingerprint per route, all advisory and stable between builds', () => {
    const report = build();
    const sec = report.findings.filter((f) => f.source === 'security');
    const at = (route: string, subject: string) => sec.find((f) => f.route === route && f.details?.subject === subject)!;
    expect(sec.map((f) => `${f.route} ${String(f.details?.subject)}`).sort()).toEqual([
      '/a referrer-policy',
      '/a x-content-type-options',
      '/b referrer-policy',
    ]);
    expect(at('/a', 'referrer-policy').groupKey).toBe(at('/b', 'referrer-policy').groupKey); // one row per fix
    expect(at('/a', 'referrer-policy').groupKey).not.toBe(at('/a', 'x-content-type-options').groupKey); // another header is another fix
    expect(at('/a', 'referrer-policy').fingerprint).not.toBe(at('/b', 'referrer-policy').fingerprint); // a baseline entry is per route
    expect(sec.every((f) => f.gating === false)).toBe(true);
    expect(report.summary.exitCode).toBe(0);
    expect(build().findings.map((f) => f.fingerprint)).toEqual(report.findings.map((f) => f.fingerprint));
  });
});
