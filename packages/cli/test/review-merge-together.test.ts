import { describe, expect, it } from 'vitest';
import { mergeAnswers } from '../src/commands/review-merge';

// What holds only for several answer files together, and what the merge writes and warns of by itself.

const finding = (over: Record<string, unknown> = {}) => ({ route: '/p', viewport: 375, category: 'layout', severity: 'low', confidence: 'high', title: 't', detail: 'd', evidence: 'e', loss: 'l', ...over });

const part = (file: string, rest: Record<string, unknown>) => ({ file, rest: { reviewer: {}, findings: [], ...rest }, specUpdates: undefined });

const merge = (parts: ReturnType<typeof part>[], routes: string[] = ['/p', '/about', '/a', '/a/b', '/products/[id]']) =>
  mergeAnswers(parts, { context: { routes, widths: [375, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings: [], known: [] });

const errors = (result: ReturnType<typeof merge>): string[] => (result.ok ? [] : result.errors);

describe('an error that only the files together earn names each file and its count', () => {
  const many = (tag: string, n: number) => Array.from({ length: n }, (_, i) => finding({ title: `${tag} ${i}` }));

  it('more findings than one review holds', () => {
    const result = merge([part('visual-answer-1.json', { findings: many('one', 101) }), part('visual-answer-2.json', { findings: many('two', 101) })]);
    expect(errors(result)).toEqual(['findings: 202 in the files together, and at most 200 can be attached (visual-answer-1.json 101, visual-answer-2.json 101); join those that are one problem with "same" in answer.json']);
  });

  it('takes 200', () => {
    expect(merge([part('a.json', { findings: many('one', 100) }), part('b.json', { findings: many('two', 100) })]).ok).toBe(true);
  });

  const answered = (question: number, over: Record<string, unknown> = {}) => ({ route: '/p', question, found: false, ...over });

  it('a question answered in two files', () => {
    const result = merge([part('visual-answer-1.json', { answers: [answered(1), answered(2)] }), part('visual-answer-2.json', { answers: [answered(1)] })]);
    expect(errors(result)).toEqual(['answers: question 1 of /p is answered 2 times (visual-answer-1.json 1, visual-answer-2.json 1); leave it in one file']);
  });

  it('the same file given twice', () => {
    const file = part('visual-answer-1.json', { answers: [answered(3, { viewport: 375 })] });
    expect(errors(merge([file, file]))).toEqual(['answers: question 3 of /p at 375 px is answered 2 times (visual-answer-1.json 2); leave it in one file']);
  });
});

describe('a numbered title', () => {
  it('is never cut inside a character, and stays within 120', () => {
    const title = `a${'\u{1F600}'.repeat(60).slice(0, 118)}`;
    const result = merge([part('answer.json', { findings: [finding({ title }), finding({ title })] })]);
    const titles = result.ok ? result.answer.findings.map((f) => f.title) : [];
    expect(titles[1]).toMatch(/ \(2\)$/);
    expect(titles[1]?.length).toBeLessThanOrEqual(120);
    expect(titles.filter((t) => /\p{Surrogate}/u.test(t))).toEqual([]);
  });
});

describe('the warning of something found and not written', () => {
  const warned = (route: string, detail: string): boolean =>
    (merge([part('visual-answer-1.json', { findings: [finding({ detail })], answers: [{ route, question: 1, found: true }] })]).warnings ?? []).length > 0;

  it.each<[string, string]>([
    ['/a', 'Also on /about the same.'],
    ['/a', 'Also on /a/b the same.'],
    ['/a', 'Also on /x/a the same.'],
    ['/about', 'Also on /about-us the same.'],
  ])('is given for %s when the detail only holds "%s"', (route, detail) => {
    expect(warned(route, detail)).toBe(true);
  });

  it.each<[string, string]>([
    ['/a', 'Also on /a.'],
    ['/a', 'The same on `/a`, and on /about.'],
    ['/a', 'Also at http://localhost:3100/a now.'],
    ['/products/[id]', 'Also on /products/[id]: the same.'],
  ])('is not given for %s when the detail says "%s"', (route, detail) => {
    expect(warned(route, detail)).toBe(false);
  });
});
