import { describe, expect, it } from 'vitest';
import type { ReviewFinding, StoredReviewKnown } from '@smokejumper/core';
import { checkLines, decisionLines } from '../src/commands/review-check';
import { mergeAnswers } from '../src/commands/review-merge';

// `fixes` of an answer (D672): a picture job says what is wrong and not what to do, so the one who joins writes that.

const ai = (title: string, over: Record<string, unknown> = {}) => ({ route: '/a', category: 'visual', severity: 'medium', confidence: 'high', title, detail: `Detail of ${title}.`, evidence: `Evidence of ${title}.`, loss: 'l', ...over });
const part = (file: string, rest: Record<string, unknown>) => ({ file, rest: { reviewer: {}, findings: [] as unknown[], ...rest }, specUpdates: undefined });
const mergeWith = (known: StoredReviewKnown[], ...parts: ReturnType<typeof part>[]) =>
  mergeAnswers(parts, { context: { routes: ['/a', '/b', '/c'], widths: [375, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings: [], known });
const merge = (...parts: ReturnType<typeof part>[]) => mergeWith([], ...parts);
const merged = (...parts: ReturnType<typeof part>[]) => {
  const result = merge(...parts);
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return result;
};
const errorsOf = (...parts: ReturnType<typeof part>[]): string[] => {
  const result = merge(...parts);
  return result.ok ? [] : result.errors;
};
const fixesOf = (...parts: ReturnType<typeof part>[]) => merged(...parts).answer.findings.map((f) => [f.title, f.suggestion]);

const CUT = ai('The price is cut');
const FAINT = ai('The hint is too faint', { route: '/b' });
const pictures = part('visual-answer-1.json', { findings: [CUT, FAINT] });
const fix = (finding: string, suggestion = 'Give it a line of its own.') => ({ finding, suggestion });

describe('fixes of answer.json', () => {
  it('say what to do for a finding of another file, and are not stored themselves', () => {
    const result = merged(part('answer.json', { fixes: [fix('visual-answer-1.json#0')] }), pictures);
    expect(result.answer.findings.map((f) => [f.title, f.suggestion])).toEqual([[CUT.title, 'Give it a line of its own.'], [FAINT.title, undefined]]);
    expect('fixes' in result.answer).toBe(false);
  });

  it('are not stored from an answer in one file either', () => {
    const { answer } = merged(part('answer.json', { findings: [CUT], fixes: [fix('answer.json#0')] }));
    expect(answer.findings[0]!.suggestion).toBe('Give it a line of its own.');
    expect('fixes' in answer).toBe(false);
  });

  it('go to the finding that stands for a group, whichever of the group they name', () => {
    const one = { findings: [CUT, ai('The price loses its end', { route: '/c' })] };
    for (const at of [0, 1])
      expect(fixesOf(part('answer.json', { same: [['visual-answer-1.json#0', 'visual-answer-1.json#1']], fixes: [fix(`visual-answer-1.json#${at}`)] }), part('visual-answer-1.json', one))).toEqual([[CUT.title, 'Give it a line of its own.']]);
  });

  it('leave the words of a finding that says what to do, and say so', () => {
    const own = part('visual-answer-1.json', { findings: [{ ...CUT, suggestion: 'Widen the card.' }] });
    const result = merged(part('answer.json', { fixes: [fix('visual-answer-1.json#0')] }), own);
    expect(result.answer.findings[0]!.suggestion).toBe('Widen the card.');
    expect(decisionLines(result)).toEqual(['not taken from "fixes": visual-answer-1.json#0 says what to do already']);
  });

  it('say how many findings they went to', () => {
    expect(decisionLines(merged(part('answer.json', { fixes: [fix('visual-answer-1.json#0'), fix('visual-answer-1.json#1')] }), pictures))).toEqual(['wrote what to do into 2 findings: visual-answer-1.json#0, visual-answer-1.json#1']);
  });

  it('do not bring back a finding that is left out', () => {
    const left = part('answer.json', { fixes: [fix('visual-answer-1.json#0')], leaveOut: [{ finding: 'visual-answer-1.json#0', kind: 'wrong', checked: 'w' }] });
    expect(fixesOf(left, pictures)).toEqual([[FAINT.title, undefined]]);
    expect(decisionLines(merged(left, pictures)).at(-1)).toBe('not taken from "fixes": visual-answer-1.json#0 was left out as wrong: w; name another finding');
  });

  it('never take the place of what a dropped repeat of the finding says to do', () => {
    const again = part('visual-answer-2.json', { findings: [{ ...CUT, suggestion: 'Widen the card.' }] });
    const result = merged(part('answer.json', { fixes: [fix('visual-answer-1.json#0')] }), pictures, again);
    expect(result.dropped).toHaveLength(1);
    expect(result.answer.findings.map((f) => f.suggestion)).toEqual(['Widen the card.', undefined]);
    expect(decisionLines(result)).toEqual(['not taken from "fixes": visual-answer-1.json#0 says what to do already']);
  });

  it('go to the finding that a repeat stands for', () => {
    const one = part('visual-answer-1.json', { findings: [CUT, FAINT] });
    const repeat = part('answer.json', { leaveOut: [{ finding: 'visual-answer-1.json#1', kind: 'repeat', of: 'visual-answer-1.json#0' }], fixes: [fix('visual-answer-1.json#1')] });
    expect(fixesOf(repeat, one)).toEqual([[CUT.title, 'Give it a line of its own.']]);
  });

  it('do not part a fault that several pages have, however different they are: the first is taken', () => {
    const pages = part('visual-answer-1.json', { findings: ['/a', '/b', '/c'].map((route) => ({ ...CUT, route })) });
    const long = (letter: string): string => letter.repeat(240);
    const result = merged(part('answer.json', { fixes: [0, 1, 2].map((i) => fix(`visual-answer-1.json#${i}`, long('xyz'[i]!))) }), pages);
    expect(result.answer.findings.map((f) => [f.route, f.alsoOn, f.suggestion])).toEqual([['/a', ['/b', '/c'], long('x')]]);
    expect(decisionLines(result).slice(-2)).toEqual([
      'not taken from "fixes": visual-answer-1.json#1 is one finding with visual-answer-1.json#0, which has one',
      'not taken from "fixes": visual-answer-1.json#2 is one finding with visual-answer-1.json#0, which has one',
    ]);
  });

  it('refuse a name that is no finding, one named twice, an empty text and a helper that writes them', () => {
    expect(errorsOf(part('answer.json', { fixes: [fix('visual-answer-1.json#7')] }), pictures)[0]).toContain('answer.json: fixes[0]: "visual-answer-1.json#7" is no finding of these files');
    expect(errorsOf(part('answer.json', { fixes: [fix('visual-answer-1.json#0'), fix('visual-answer-1.json#0')] }), pictures)).toEqual(['answer.json: fixes[1]: "visual-answer-1.json#0" is named a second time; name a finding once']);
    expect(errorsOf(part('answer.json', { fixes: [fix('visual-answer-1.json#0', ' ')] }), pictures)[0]).toContain('fixes[0].suggestion');
    expect(errorsOf(part('answer.json', {}), part('visual-answer-1.json', { findings: [CUT], fixes: [fix('visual-answer-1.json#0')] }))[0]).toContain('visual-answer-1.json: fixes: only the file of the whole review');
  });
});

describe('--check names what says no fix', () => {
  const lines = (...parts: ReturnType<typeof part>[]) => checkLines(parts.map((p) => ({ file: p.file, findings: p.rest.findings as ReviewFinding[] })), merged(...parts), []);
  const waiting = (...parts: ReturnType<typeof part>[]): string[] => {
    const all = lines(...parts);
    const at = all.findIndex((line) => line.includes('"fixes"'));
    return at < 0 ? [] : all.slice(at, -1);
  };

  it('for each finding above low, and for no low one', () => {
    const mixed = part('visual-answer-1.json', { findings: [CUT, { ...FAINT, severity: 'high' }, ai('The hint is small', { severity: 'low', category: 'ux' }), ai('The icon is grey', { suggestion: 'Make it black.' })] });
    expect(waiting(part('answer.json', {}), mixed)).toEqual([
      '2 findings above low do not say what to do; write it in "fixes" of answer.json, as pack.md says:',
      '  visual-answer-1.json#0  The price is cut',
      '  visual-answer-1.json#1  The hint is too faint',
    ]);
  });

  it('by its place in the file, when others of that file are left out', () => {
    const left = { leaveOut: [{ finding: 'visual-answer-1.json#0', kind: 'wrong', checked: 'w' }] };
    expect(waiting(part('answer.json', left), pictures)).toEqual(['1 finding above low does not say what to do; write it in "fixes" of answer.json, as pack.md says:', '  visual-answer-1.json#1  The hint is too faint']);
  });

  it('for one that an earlier review rated above low', () => {
    const low = part('visual-answer-1.json', { findings: [{ ...CUT, severity: 'low', category: 'ux' }] });
    const known = [{ run: 'r1', route: '/a', category: 'ux', severity: 'high', title: CUT.title }] as unknown as StoredReviewKnown[];
    const result = mergeWith(known, part('answer.json', {}), low);
    expect(result.ok && result.unfixed?.map((p) => `${p.file}#${p.index}`)).toEqual(['visual-answer-1.json#0']);
  });

  it('and nothing once each has one', () => {
    expect(waiting(part('answer.json', { fixes: [fix('visual-answer-1.json#0'), fix('visual-answer-1.json#1')] }), pictures)).toEqual([]);
  });
});
