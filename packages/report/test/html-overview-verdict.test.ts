/** One verdict, explained: why a run of draft specs passes, and the failed rule verdicts beside it (D449). */
import { describe, expect, it } from 'vitest';
import type { AskedSpec, Finding, Judgment, Report, StoredReviewJudgment } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import { CSS } from '../src/html/css';
import { healthBlock } from '../src/html/tab-overview';
import { renderMarkdown } from '../src/index';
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
    expect(lineOf(drafted({ specs: 4, findings: 9, journeys: 2 }, asked), 'drafts')).toBe('PASS because the 4 specs are drafts: 9 findings would fail an approved spec');
  });

  it('counts the draft specs without "the" when an approved spec ran too', () => {
    const asked = [spec('a', 'draft'), spec('b', 'draft'), spec('c', 'approved')];
    expect(lineOf(drafted({ specs: 2, findings: 1, journeys: 0 }, asked), 'drafts')).toBe('PASS because 2 specs are drafts: 1 finding would fail an approved spec');
  });

  it('speaks of one spec', () => {
    expect(lineOf(drafted({ specs: 1, findings: 1, journeys: 1 }), 'drafts')).toBe('PASS because 1 spec is a draft: 1 finding would fail an approved spec');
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

describe('a run that passed though journeys of draft specs failed', () => {
  const sentenceOf = (r: Report): string => textOf(/<div data-part="verdict"[\s\S]*?<span>([\s\S]*?)<\/span>/.exec(healthBlock(ctxOf(r)))![1]!);
  const leadOf = (r: Report): string => renderMarkdown(r).split('\n').find((text) => text.includes(' Run against ') || text.includes(' Crawl of '))!;
  const journeys = (n: number, findings: Finding[] = []): Report =>
    report(findings, { summary: { ...summaryOf(), exitCode: 0, gating: 0, draftFailures: { specs: 2, findings: 0, journeys: n } } });

  it.each<[number, string]>([
    [1, '1 journey failed; it is a draft, so it does not count yet.'],
    [2, '2 journeys failed; they are drafts, so they do not count yet.'],
  ])('says so in the first sentence, on the page and in summary.md (%i)', (n, sentence) => {
    expect(sentenceOf(journeys(n))).toBe(sentence);
    expect(leadOf(journeys(n))).toContain(`**Passed. ${sentence}** Crawl of `);
  });

  // the count of suggestions stands in the header and on the list, and the first screen has no room to say it twice (D364)
  it('is the whole sentence, with suggestions or without, and never says that every check passed', () => {
    const r = journeys(2, [finding({ gating: false, severity: 'high' })]);
    expect(sentenceOf(r)).toBe('2 journeys failed; they are drafts, so they do not count yet.');
    expect(healthBlock(ctxOf(journeys(2)))).not.toContain('every check passed');
  });

  it('is not said a second time in the line about the draft specs, which keeps the findings', () => {
    const both = report([], { summary: { ...summaryOf(), exitCode: 0, gating: 0, draftFailures: { specs: 2, findings: 9, journeys: 2 } } });
    expect(lineOf(both, 'drafts')).toBe('PASS because 2 specs are drafts: 9 findings would fail an approved spec');
    expect(lineOf(journeys(2), 'drafts')).toBeNull();
  });

  it.each<[string, Report]>([
    ['no draft journey failed', journeys(0)],
    ['the report has no count, as before it existed', report([], { summary: { ...summaryOf(), exitCode: 0, gating: 0 } })],
  ])('keeps the usual sentences when %s', (_label, r) => {
    expect(sentenceOf(r)).toBe(COPY.verdict.passClean(1));
    expect(leadOf(r).startsWith('**No gating findings.**')).toBe(true);
  });

  // the verdict sentence of such a run says why it is incomplete, so the failed journeys stand on a line of their own
  it.each([2, 3] as const)('names the failed journeys of drafts under an incomplete verdict too, on the page and in summary.md (exit %i)', (exitCode) => {
    const r = exitWith(journeys(2), exitCode);
    const sentence = '2 journeys failed; they are drafts, so they do not count yet.';
    expect(sentenceOf(r)).not.toContain('journeys failed'); // control: the verdict sentence is that of the incomplete run
    expect(textOf(/<p class="cause" data-field="draft-journeys">(.*?)<\/p>/s.exec(healthBlock(ctxOf(r)))?.[1] ?? '')).toBe(sentence);
    const lead = renderMarkdown(r).split('\n').find((text) => text.includes(' Run against ') || text.includes(' Crawl of '))!;
    expect(lead).toContain(`** ${sentence} `);
    expect(lead).not.toContain('Passed.');
  });

  it.each([0, 1, 3] as const)('has no such line where the verdict sentence says them or the run failed (exit %i)', (exitCode) => {
    expect(healthBlock(ctxOf(exitWith(journeys(exitCode === 3 ? 0 : 2), exitCode)))).not.toContain('draft-journeys');
  });

  it('keeps the sentence of a run that failed', () => {
    const r = exitWith(journeys(2), 1);
    expect(sentenceOf(r)).not.toContain('journeys failed');
    expect(leadOf(r)).not.toContain('Passed.');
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
    expect(lineOf(r, 'judgments')).toBe('AI judged 3 spec rules as failed (advisory); the report does not list them');
  });

  it('stands on a failed run too', () => {
    expect(lineOf(report([mustFix()], { judgments: [judged('fail')] }), 'judgments')).toContain('1 spec rule');
  });

  it('says nothing when no rule failed', () => {
    expect(lineOf(report([], { judgments: [judged('pass'), judged('unsure', 'x')] }), 'judgments')).toBeNull();
  });
});
