import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { analysisState, CATEGORIES, categoryOf, isSecretLeak, LEVELS, levelOf, reviewState } from '../src/classify';
import { finding, report } from './helpers';

const T = '2026-12-03T12:00:00.000Z';

type Review = NonNullable<Report['review']>;
const aiFinding = (): Review['findings'][number] => ({
  route: '/products', category: 'wording', severity: 'low', confidence: 'medium', title: 'Odd label', detail: 'The label reads oddly.', evidence: 'screenshot',
});
const review = (over: Partial<Review>): Review => ({ reviewer: { model: 'm' }, ingestedAt: T, findings: [], ...over });

describe('levelOf', () => {
  it.each([
    [{ gating: true, severity: 'low', status: 'new' }, 'must'],
    [{ gating: false, severity: 'critical', status: 'new' }, 'should'], // a leaked secret
    [{ gating: false, severity: 'high', status: 'baseline' }, 'should'],
    [{ gating: false, severity: 'medium', status: 'new' }, 'should'], // a11y impact moderate
    [{ gating: false, severity: 'low', status: 'new' }, 'look'], // a11y impact minor
    [{ gating: false, severity: 'info', status: 'new' }, 'look'],
    [{ gating: false, severity: 'critical', status: 'suppressed' }, 'ignored'],
    [{ gating: true, severity: 'high', status: 'suppressed' }, 'ignored'], // suppressed is tested before gating, the order fixCounts of core has
  ] as const)('levelOf(%o) is %s', (f, level) => expect(levelOf(f)).toBe(level));

  it('names the four levels in the order the page shows them', () => {
    expect(LEVELS).toEqual(['must', 'should', 'look', 'ignored']);
  });
});

describe('categoryOf', () => {
  it.each([
    ['overflow', 'layout'], ['console', 'errors'], ['flow', 'errors'], ['failed-requests', 'network'],
    ['duplicate-requests', 'network'], ['a11y', 'a11y'], ['broken-links', 'links'], ['vitals', 'performance'],
    ['perf', 'performance'], ['security', 'security'], ['page', 'unchecked'],
  ] as const)('a %s finding is in the category %s', (source, category) => expect(categoryOf({ source })).toBe(category));

  it('names the eight categories in the order the page shows them', () => {
    expect(CATEGORIES).toEqual(['a11y', 'layout', 'errors', 'network', 'links', 'performance', 'security', 'unchecked']);
  });
});

describe('isSecretLeak', () => {
  it.each([
    [{ source: 'security', status: 'new', details: { ruleId: 'secret-in-page' } }, true],
    [{ source: 'security', status: 'baseline', details: { ruleId: 'secret-in-url' } }, true],
    [{ source: 'security', status: 'suppressed', details: { ruleId: 'secret-in-page' } }, false], // ignored on purpose
    [{ source: 'security', status: 'new', details: { ruleId: 'cookie-flags' } }, false], // another security rule
    [{ source: 'security', status: 'new' }, false], // no rule id
    [{ source: 'console', status: 'new', details: { ruleId: 'secret-in-page' } }, false], // the rule id of another source
  ] as const)('isSecretLeak(%o) is %s', (over, expected) => {
    expect(isSecretLeak(finding({ ...over, gating: false, severity: 'critical' }))).toBe(expected);
  });
});

describe('reviewState', () => {
  it.each([
    [{ review: review({ kind: 'judge-only' }) }, 'judge-only'],
    [{ review: review({ kind: 'pages', findings: [aiFinding()] }) }, 'ran'],
    [{ review: review({ kind: 'pages', findings: [] }) }, 'ran-empty'],
    [{ review: review({ findings: [aiFinding()] }) }, 'ran'], // a 0.2 review has no kind
    [{ review: review({ findings: [] }) }, 'ran-empty'], // a 0.2 review with no suggestion
    [{ reviewStatus: { state: 'not-run', reason: 'unattended', recordedAt: T } }, 'not-run'],
    [{ review: review({ kind: 'judge-only' }), reviewStatus: { state: 'not-run', reason: 'declined', recordedAt: T } }, 'judge-only'], // a judge-only ingest keeps the status
    [{}, 'not-recorded'],
  ] as const)('reviewState(%o) is %s', (over, state) => expect(reviewState(report([], over))).toBe(state));
});

describe('analysisState', () => {
  it.each([
    [{ analysisStats: { computedAt: T, passes: 6, flags: 0 } }, 'nothing-odd'],
    [{ analysisStats: { computedAt: T, passes: 6, flags: 30 } }, 'flagged-not-asked'],
    [{}, 'not-computed'],
  ] as const)('analysisState(%o) is %s', (over, state) => expect(analysisState(report([], over))).toBe(state));

  it('a stored analysis reads analysed whatever the stats say', () => {
    // `report.analysis` is the key tab-anomalies.ts:37 reads; its shape is at tab-anomalies.ts:13-22
    const stored = { reviewer: { model: 'm' }, compare: null, ingestedAt: T, anomalies: [] };
    expect(analysisState(report([], { analysis: stored, analysisStats: { computedAt: T, passes: 6, flags: 0 } }))).toBe('analysed');
  });
});
