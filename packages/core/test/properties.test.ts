import { fc, test } from '@fast-check/vitest';
import { posix } from 'node:path';
import { describe, expect } from 'vitest';
import { buildReport, fingerprint, normalizeTarget, runNameProblem, type ReportMeta, type RunOutcome } from '../src/index';

const fragment = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.constantFrom(
    'http://a.test:3000', 'https://shop.example.com', '/api/orders/9f86d081884c7d65', '/u/550e8400-e29b-41d4-a716-446655440000/x',
    '?q=1&r=2', '&page=7', '.card_title__a1B2c', '.card-module__2nWZka__card', '/_next/static/chunks/app-3f9a8c1e2b.js',
    'h1.title', 'li:nth-of-type(3)', ' ', 'GET ', '12345678', '__abcde', '-module__',
  ),
);
const target = fc.array(fragment, { maxLength: 8 }).map((parts) => parts.join(''));

describe('core properties', () => {
  test.prop([target], { numRuns: 500 })('normalizeTarget is idempotent', (t) => {
    const once = normalizeTarget(t);
    expect(normalizeTarget(once)).toBe(once);
  });

  test.prop([fc.oneof(fc.string(), fc.stringMatching(/^[a-z0-9._\/-]{1,70}$/))], { numRuns: 500 })(
    'an accepted run name is always one folder directly under the runs directory',
    (s) => {
      if (runNameProblem(s) !== null) return;
      expect(posix.dirname(posix.join('/runs', s))).toBe('/runs');
      expect(posix.basename(posix.join('/runs', s))).toBe(s);
      expect(s).not.toBe('latest.txt');
    },
  );

  const meta: ReportMeta = { toolVersion: '0', runId: 'r', mode: 'run', baseURL: 'http://x', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
  const raw = (viewport: number): RunOutcome['findings'][number] => ({
    checkId: 'overflow', severity: 'high', gating: true, message: `at ${viewport}`, target: 'clip:.card', route: '/a',
    url: 'http://x/a', viewport, evidence: {},
  });

  test.prop([fc.uniqueArray(fc.integer({ min: 200, max: 4000 }), { minLength: 1, maxLength: 6 })], { numRuns: 200 })(
    'one finding seen at any set of viewports merges into one finding listing them ascending, with a viewport-free fingerprint',
    (viewports) => {
      const outcome: RunOutcome = {
        pages: [], findings: viewports.map(raw), flows: [], judgments: [], judgeInputs: [], warnings: [],
        startedAt: '2026-12-03T12:00:00.000Z', durationMs: 1, budgetExhausted: false,
      };
      const report = buildReport(outcome, meta, { baseline: null, specs: [] });
      expect(report.findings).toHaveLength(1);
      expect(report.findings[0]!.viewports).toEqual([...viewports].sort((a, b) => a - b));
      expect(report.findings[0]!.fingerprint).toBe(fingerprint('overflow', '/a', 'clip:.card'));
    },
  );
});
