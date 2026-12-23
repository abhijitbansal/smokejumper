/** One verdict, explained: why a run of draft specs passes, and the failed rule verdicts beside it (D449). */
import { describe, expect, it } from 'vitest';
import type { AskedSpec, Judgment, Report, StoredReviewJudgment } from '@smokejumper/core';
import { CSS } from '../src/html/css';
import { healthBlock } from '../src/html/tab-overview';
import { finding, report, textOf } from './helpers';
import { baseRun, ctxOf, exitWith, mustFix, summaryOf, T } from './html-overview-shared';

const lineOf = (r: Report, name: 'drafts' | 'judgments'): string | null => {
  const found = new RegExp(`<p class="cause" data-field="${name}">(.*?)</p>`, 's').exec(healthBlock(ctxOf(r)));
  return found === null ? null : textOf(found[1]!);
};

const spec = (id: string, status: AskedSpec['status'], run: AskedSpec['run'] = 'yes'): AskedSpec => ({ id, route: `/${id}`, run, status, flows: [], invariants: [], ignores: [], digest: 'd' });

/** A run that passes with `draftFailures`, over the specs `asked` names. */
function drafted(failures: unknown, asked: AskedSpec[] = []): Report {
  return report([finding({ gating: false })], {
    run: { ...baseRun, ...(asked.length === 0 ? {} : { asked: { specs: asked, more: 0 } }) },
    summary: { ...summaryOf(), draftFailures: failures as Report['summary']['draftFailures'] },
  });
}

describe('why a run of draft specs passes', () => {
  it('says what would fail an approved spec, when every spec that ran is a draft', () => {
    const asked = [spec('a', 'draft'), spec('b', 'draft'), spec('c', 'draft'), spec('d', 'draft'), spec('old', 'approved', 'excluded')];
    expect(lineOf(drafted({ specs: 4, findings: 9, journeys: 2 }, asked), 'drafts')).toBe(
      'PASS because the 4 specs are drafts: 9 findings and 2 failed journeys would fail an approved spec',
    );
  });

  it('counts the draft specs without "the" when an approved spec ran too', () => {
    const asked = [spec('a', 'draft'), spec('b', 'draft'), spec('c', 'approved')];
    expect(lineOf(drafted({ specs: 2, findings: 1, journeys: 0 }, asked), 'drafts')).toBe('PASS because 2 specs are drafts: 1 finding would fail an approved spec');
  });

  it('speaks of one spec and of journeys alone', () => {
    expect(lineOf(drafted({ specs: 1, findings: 0, journeys: 1 }), 'drafts')).toBe('PASS because 1 spec is a draft: 1 failed journey would fail an approved spec');
  });

  it.each<[string, unknown]>([
    ['the report has no count, as before it existed', undefined],
    ['the count is not a number', { specs: 'four', findings: 9, journeys: 2 }],
    ['nothing would fail', { specs: 1, findings: 0, journeys: 0 }],
  ])('says nothing when %s', (_label, failures) => {
    expect(lineOf(drafted(failures), 'drafts')).toBeNull();
  });

  it.each([1, 3] as const)('says nothing on a run that did not pass (exit %i)', (exitCode) => {
    expect(lineOf(exitWith(drafted({ specs: 1, findings: 2, journeys: 0 }), exitCode), 'drafts')).toBeNull();
  });
});

const judged = (verdict: Judgment['verdict'], invariant = 'i'): Judgment => ({ specId: 'a', route: '/a', invariant, verdict, reason: 'r', evidence: {} });
const agent = (verdict: StoredReviewJudgment['verdict'], invariant = 'i'): StoredReviewJudgment => ({ specId: 'a', route: '/a', invariant, verdict, reason: 'r' });
const review = (judgments: StoredReviewJudgment[]): NonNullable<Report['review']> => ({ reviewer: {}, ingestedAt: T, kind: 'judge-only', findings: [], judgments });

describe('the failed rule verdicts beside the verdict', () => {
  it('counts those of the judge and of the agent, as advisory', () => {
    const r = report([], { judgments: [judged('fail', 'one'), judged('pass', 'two')], review: review([agent('fail', 'three'), agent('unsure', 'four')]) });
    expect(lineOf(r, 'judgments')).toBe('AI judged 2 spec rules as failed (advisory): “one” (/a), “three” (/a)');
  });

  it('counts a rule both judged as failed once', () => {
    const r = report([], { judgments: [judged('fail')], review: review([agent('fail')]) });
    expect(lineOf(r, 'judgments')).toBe('AI judged 1 spec rule as failed (advisory): “i” (/a)');
  });

  it('mark AI in the colour the report gives to AI', () => {
    expect(healthBlock(ctxOf(report([], { judgments: [judged('fail')] })))).toContain('<b>AI</b>');
    expect(CSS).toMatch(/\[data-field="judgments"\] b[^{]*\{[^}]*color:var\(--sj-ai\)/);
  });

  it('takes the count of the summary when it is the larger one', () => {
    const r = report([], { summary: { ...summaryOf(), judgments: { pass: 0, fail: 3, unsure: 0, skipped: 0 } } });
    expect(lineOf(r, 'judgments')).toBe('AI judged 3 spec rules as failed (advisory)');
  });

  it('stands on a failed run too', () => {
    expect(lineOf(report([mustFix()], { judgments: [judged('fail')] }), 'judgments')).toContain('1 spec rule');
  });

  it('says nothing when no rule failed', () => {
    expect(lineOf(report([], { judgments: [judged('pass'), judged('unsure', 'x')] }), 'judgments')).toBeNull();
  });
});
