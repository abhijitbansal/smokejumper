import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { eachReviewFinding, ReportSchema, type ReviewFinding, type StoredReviewKnown } from '@smokejumper/core';
import { checkLines, decisionLines } from '../src/commands/review-check';
import { mergeAnswers } from '../src/commands/review-merge';
import { joinSmall } from '../src/commands/review-small';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { pg, project, report, review } from './review-shared';

// `small` of an answer (D650): what only looks less tidy is joined by kind into one finding that keeps every place.

const ai = (title: string, over: Record<string, unknown> = {}) => ({ route: '/a', category: 'layout', severity: 'low', confidence: 'high', title, detail: `Detail of ${title}.`, evidence: `Evidence of ${title}.`, ...over });
const part = (file: string, rest: Record<string, unknown>) => ({ file, rest: { reviewer: {}, findings: [] as unknown[], ...rest }, specUpdates: undefined });
const merge = (parts: ReturnType<typeof part>[], known: StoredReviewKnown[] = []) =>
  mergeAnswers(parts, { context: { routes: ['/a', '/b', '/c'], widths: [375, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings: [], known });
const merged = (parts: ReturnType<typeof part>[], known: StoredReviewKnown[] = []) => {
  const result = merge(parts, known);
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return result;
};
const errorsOf = (...parts: ReturnType<typeof part>[]): string[] => {
  const result = merge(parts);
  return result.ok ? [] : result.errors;
};
const titles = (parts: ReturnType<typeof part>[], known: StoredReviewKnown[] = []): string[] => merged(parts, known).answer.findings.map((f) => f.title);

const GAP = ai('The gap is wider on the left');
const ROW = ai('The cards end at two heights', { route: '/b', viewport: 1440 });
const LINE = ai('The heading breaks after one word', { route: '/b', category: 'visual' });
const TYPO = ai('The word Contcat is a typing slip', { category: 'wording' });

describe('small findings of one kind', () => {
  it('become one finding that holds each of them whole', () => {
    const { answer } = merged([part('answer.json', { findings: [GAP, TYPO, ROW], small: ['answer.json#0', 'answer.json#2'] })]);
    expect(answer.findings).toHaveLength(2);
    const [typo, line] = answer.findings;
    expect(typo).toEqual(TYPO);
    expect(line).toMatchObject({ title: '2 small layout points', route: '/a', alsoOn: ['/b'], category: 'layout', severity: 'low', small: [GAP, ROW] });
    expect(line!.detail).toBe('/a: The gap is wider on the left. /b: The cards end at two heights.');
    expect(line!.evidence).toBe('/a: Evidence of The gap is wider on the left. /b: Evidence of The cards end at two heights.');
    expect('small' in answer).toBe(false);
  });

  it('are joined over all the files, and by kind', () => {
    const parts = [
      part('answer.json', { findings: [GAP, LINE], small: ['answer.json#0', 'answer.json#1', 'visual-answer-1.json#0', 'visual-answer-1.json#1'] }),
      part('visual-answer-1.json', { findings: [{ ...ROW, loss: 'l' }, ai('The icon sits low', { route: '/c', category: 'visual', loss: 'l' })] }),
    ];
    expect(titles(parts)).toEqual(['2 small layout points', '2 small visual points']);
  });

  it('stay as they are when a kind has one', () => {
    expect(titles([part('answer.json', { findings: [GAP, LINE], small: ['answer.json#0', 'answer.json#1'] })])).toEqual([GAP.title, LINE.title]);
  });

  it('and nothing is joined that the answer does not name', () => {
    expect(titles([part('answer.json', { findings: [GAP, ROW] })])).toEqual([GAP.title, ROW.title]);
  });

  it('are as sure as the least sure of them', () => {
    const { answer } = merged([part('answer.json', { findings: [GAP, { ...ROW, confidence: 'low' }], small: ['answer.json#0', 'answer.json#1'] })]);
    expect(answer.findings[0]!.confidence).toBe('low');
  });
});

describe('what is never small', () => {
  it('a finding above low refuses the answer', () => {
    expect(errorsOf(part('answer.json', { findings: [{ ...GAP, severity: 'medium' }], small: ['answer.json#0'] }))).toEqual(['answer.json: small[0]: "answer.json#0" is of severity medium, and only a finding of severity low is a small one']);
  });

  it('a name that is no finding, or stands twice, refuses the answer', () => {
    expect(errorsOf(part('answer.json', { findings: [GAP], small: ['answer.json#4'] }))[0]).toContain('small[0]: "answer.json#4" is no finding of these files');
    expect(errorsOf(part('answer.json', { findings: [GAP], small: ['answer.json#0', 'answer.json#0'] }))[0]).toContain('is named a second time');
  });

  it('a picture job may not say it', () => {
    expect(errorsOf(part('answer.json', {}), part('visual-answer-1.json', { findings: [{ ...GAP, loss: 'l' }], small: ['visual-answer-1.json#0'] }))[0]).toContain('visual-answer-1.json: small: only the file of the whole review');
  });

  it('one that a repeat raised keeps its own line', () => {
    const parts = [part('answer.json', { findings: [GAP, ROW, ai('The gap hides a button', { severity: 'high' })], small: ['answer.json#0', 'answer.json#1'], leaveOut: [{ finding: 'answer.json#2', kind: 'repeat', of: 'answer.json#0' }] })];
    expect(titles(parts)).toEqual([GAP.title, ROW.title]);
  });

  it('one that an earlier review rated higher keeps its own line', () => {
    const known: StoredReviewKnown[] = [{ route: '/a', url: 'http://x/a', category: 'layout', severity: 'medium', title: GAP.title, run: 'r1' }];
    expect(titles([part('answer.json', { findings: [GAP, ROW], small: ['answer.json#0', 'answer.json#1'] })], known)).toEqual([GAP.title, ROW.title]);
  });

  it('one that rests on an instruction of the owner keeps its own line', () => {
    const list = [GAP, ROW, { ...ai('The footer is uneven'), instruction: 'c1' }].map((finding) => ({ finding, members: [finding] })) as Array<{ finding: ReviewFinding; members: ReviewFinding[] }>;
    const { findings } = joinSmall({ findings: list.map((l) => l.finding), members: list.map((l) => l.members) }, () => true, []);
    expect(findings.map((f) => f.title)).toEqual(['The footer is uneven', '2 small layout points']);
  });

  it('one that is left out is not brought back', () => {
    const third = ai('The footer is uneven', { route: '/c' });
    const { answer } = merged([part('answer.json', { findings: [GAP, ROW, third], small: ['answer.json#0', 'answer.json#1', 'answer.json#2'], leaveOut: [{ finding: 'answer.json#1', kind: 'wrong', checked: 'w' }] })]);
    expect(answer.findings.map((f) => f.small?.map((m) => m.title))).toEqual([[GAP.title, third.title]]);
  });
});

describe('small beside the other decisions', () => {
  it('the first of `same` stands for its group', () => {
    const { answer } = merged([part('answer.json', { findings: [GAP, ai('The left gap is off', { route: '/c' }), ROW], same: [['answer.json#0', 'answer.json#1']], small: ['answer.json#0', 'answer.json#2'] })]);
    expect(answer.findings).toHaveLength(1);
    expect(answer.findings[0]!.small?.[0]).toMatchObject({ title: GAP.title, alsoOn: ['/c'] });
    expect(answer.findings[0]!.alsoOn).toEqual(['/b', '/c']);
  });

  it('a summary finds the joined line by the name of any of them', () => {
    const result = merged([part('answer.json', { findings: [TYPO, GAP, ROW], small: ['answer.json#1', 'answer.json#2'], summary: [{ text: 'Correct the word first.', findings: ['answer.json#0'] }, { text: 'Then tidy the layout.', findings: ['answer.json#2'] }] })]);
    expect(result.summary?.map((b) => b.review)).toEqual([[0], [1]]);
  });

  it('says what it joined, and asks for the sort while low findings have none', () => {
    const files = (over: Record<string, unknown>) => [part('answer.json', { findings: [GAP, ROW], ...over })];
    const list = [{ file: 'answer.json', findings: [GAP, ROW] as never[] }];
    const done = merged(files({ small: ['answer.json#0', 'answer.json#1'] }));
    expect(decisionLines(done)).toEqual(['put 2 small findings into one line, "2 small layout points": answer.json#0, answer.json#1']);
    expect(checkLines(list, done, []).join('\n')).not.toContain('not sorted');
    expect(checkLines(list, merged(files({})), []).join('\n')).toContain('2 findings of severity low are not sorted: name those that only look less tidy in "small" of answer.json');
    expect(checkLines(list, merged(files({ small: [] })), []).join('\n')).not.toContain('not sorted');
  });
});

describe('review --ingest with small findings', () => {
  it('stores the line with each of them, says how many it joined, and a later review knows each by its own title', async () => {
    const { cwd, dir } = await project(report([pg('/pricing', 375), pg('/pricing', 1440)]));
    expect((await review(cwd, [dir])).code).toBe(0);
    const file = join(dir, 'review', 'answer.json');
    const findings = [ai('The gap is wider on the left', { route: '/pricing' }), ai('The cards end at two heights', { route: '/pricing' }), ai('The word Contcat is a typing slip', { route: '/pricing', category: 'wording' })];
    writeFileSync(file, JSON.stringify({ reviewer: {}, findings, small: ['answer.json#0', 'answer.json#1'] }));
    const f = fakeIo(cwd);
    expect(await runCli(['review', dir, '--ingest', file], f.io)).toBe(0);
    expect(f.stderr()).toContain('attached 2 findings (2 low; 3 in the files, 1 joined into another)');
    const stored = ReportSchema.parse(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')));
    expect(stored.review!.findings.map((f) => [f.title, f.small?.map((m) => m.title)])).toEqual([[findings[2]!.title, undefined], ['2 small layout points', [findings[0]!.title, findings[1]!.title]]]);
    expect(eachReviewFinding(stored.review!.findings).map((f) => f.title)).toEqual([findings[2]!.title, findings[0]!.title, findings[1]!.title]);
  });
});
