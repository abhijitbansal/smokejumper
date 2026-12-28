import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import {
  analysisState, CATEGORIES, categoryOf, criticalityOf, daysBeforeRun, isSecretLeak, LEVELS, levelOf, pageKindOf, REVIEWED_STALE_DAYS, reviewedState, reviewState,
} from '../src/classify';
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
    ['content', 'content'], ['page-basics', 'content'],
  ] as const)('a %s finding is in the category %s', (source, category) => expect(categoryOf({ source })).toBe(category));

  it('names the nine categories in the order the page shows them', () => {
    expect(CATEGORIES).toEqual(['a11y', 'layout', 'content', 'errors', 'network', 'links', 'performance', 'security', 'unchecked']);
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
    [{ source: 'security', status: 'new', details: { ruleId: 'secret-in-page', kind: 'google-api-key' } }, false], // a browser key is meant to be in the page (D456)
    [{ source: 'security', status: 'new', details: { ruleId: 'secret-in-page', kind: 'aws-access-key-id' } }, true],
    [{ source: 'security', status: 'new', details: { ruleId: 'secret-in-url', kind: 'google-api-key' } }, true], // sent to another origin than Google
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

// the spec fields (D336): the run started on 2026-12-19; 90 days before is 2026-09-20
describe('reviewedState', () => {
  it.each([
    ['2026-12-19', 'fresh'], // the day of the run
    ['2026-09-20', 'fresh'], // exactly 90 days before: not more than 90
    ['2026-09-19', 'stale'], // 91 days before
    ['2027-01-05', 'fresh'], // a date after the run is not old
    [undefined, 'never'],
    ['not a date', 'never'],
    ['2026-13-45', 'never'], // a text of the right shape that is no day
  ] as const)('reviewedState of %s is %s', (at, state) => expect(reviewedState(at, '2026-12-19T10:00:00.000Z')).toBe(state));

  it('measures against the day the run started in UTC, never a clock', () => {
    // 23:30 UTC on the 19th is still the 19th: 2026-09-20 stays fresh (an offset or local-day reading would move the day)
    expect(reviewedState('2026-09-20', '2026-12-19T23:30:00.000Z')).toBe('fresh');
    expect(reviewedState('2026-09-20', '2026-12-20T00:30:00.000Z')).toBe('stale');
  });

  it('says 90 days', () => expect(REVIEWED_STALE_DAYS).toBe(90));
});

// the number the Routes row says after "changed by an AI refresh": the same two days `reviewedState` compares
describe('daysBeforeRun', () => {
  it.each([
    ['2026-06-01', '2026-12-19T10:00:00.000Z', 201],
    ['2026-12-18', '2026-12-19T00:00:00.000Z', 1],
    ['2026-12-19', '2026-12-19T23:59:00.000Z', 0],
    ['2027-01-05', '2026-12-19T10:00:00.000Z', -17], // a date after the run is a negative number of days
    ['2026-06-01T09:30:00Z', '2026-12-19T10:00:00.000Z', 201], // a time after the day is ignored, as `reviewedState` ignores it
  ] as const)('the days from %s to a run started at %s is %i', (at, started, days) => expect(daysBeforeRun(at, started)).toBe(days));

  it.each([[undefined], ['not a date'], ['2026-13-45']] as const)('%s is not a day, so there is no count', (at) => expect(daysBeforeRun(at, '2026-12-19T10:00:00.000Z')).toBeNull());
  it('a run start that is no date gives no count', () => expect(daysBeforeRun('2026-06-01', 'yesterday')).toBeNull());
});

describe('criticalityOf', () => {
  const specs = [{ route: '/checkout', criticality: 'high' as const }, { route: '/about', criticality: 'low' as const }, { route: '/x' }];
  it.each([
    [specs, '/checkout', 'high'],
    [specs, '/about', 'low'],
    [specs, '/nope', 'normal'], // no fact for the route
    [undefined, '/checkout', 'normal'], // no spec facts at all
    [specs, '/x', 'normal'], // a fact with no criticality
  ] as const)('criticalityOf %#: %s is %s', (facts, route, want) => expect(criticalityOf(route, facts)).toBe(want));
});

describe('pageKindOf', () => {
  it.each([
    [{ details: { kind: 'unreachable' }, message: 'x' }, 'unreachable'], // a 0.3 finding says its kind
    [{ message: 'Page did not load: page.goto: Timeout 30000ms exceeded.' }, 'unreachable'], // a 0.2 finding is read from its message
    [{ message: 'Page was redirected to the login page (/login) and not checked there: the page needs a sign-in' }, 'redirected-to-login'],
    [{ message: 'Page was redirected to another origin (https://idp.example) and not checked there' }, 'redirected-offsite'],
    [{ message: 'Page was redirected to another path (/home) instead of /a and not checked there' }, 'redirected-elsewhere'],
    [{ message: 'something else entirely' }, undefined],
    [{ details: { kind: 'made-up' }, message: 'Page did not load: x' }, 'unreachable'], // an unknown stored kind falls back to the message
  ] as const)('pageKindOf %#', (over, kind) => expect(pageKindOf(finding({ source: 'page', ...over }))).toBe(kind));

  it('reads no kind from a finding of another check', () => expect(pageKindOf(finding({ source: 'overflow', message: 'Page did not load' }))).toBeUndefined());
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
