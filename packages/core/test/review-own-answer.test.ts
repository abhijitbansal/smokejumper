import { describe, expect, it } from 'vitest';
import { ReportSchema, validateReviewAnswer, type ReviewAnswerContext } from '../src/index';

const ctx: ReviewAnswerContext = {
  routes: ['/', '/pricing', '/cart'],
  widths: [375, 1280],
  invariants: [],
  pack: { routes: [{ route: '/', urls: ['http://localhost/'] }, { route: '/pricing', urls: ['http://localhost/pricing'] }], widths: [375, 1280] },
  instructions: ['c1', 's1'],
};

const finding = { route: '/pricing', category: 'wording', severity: 'low', confidence: 'high', title: 'A price has no currency', detail: 'The price reads 12.', evidence: 'text "12"' };
const idea = { title: 'Three buttons weigh the same', page: '/pricing', evidence: '3 filled buttons: "Buy", "Trial", "Talk to us"', suggestion: 'Fill only "Buy".' };
const answer = (extra: object) => ({ reviewer: {}, findings: [], ...extra });

const errors = (extra: object, context = ctx): string[] => {
  const result = validateReviewAnswer(answer(extra), context);
  return result.ok ? [] : result.errors;
};

describe('validateReviewAnswer with the instructions of the user', () => {
  it('takes a finding that names an instruction of the pack and a result for each', () => {
    const result = validateReviewAnswer(answer({ findings: [{ ...finding, instruction: 'c1' }], instructions: [{ id: 'c1', result: 'broken' }, { id: 's1', result: 'unsure', note: 'The page shows no address line.' }] }), ctx);
    expect(result.ok && result.answer.findings[0]?.instruction).toBe('c1');
    expect(result.ok && result.answer.instructions).toEqual([{ id: 'c1', result: 'broken' }, { id: 's1', result: 'unsure', note: 'The page shows no address line.' }]);
  });

  it('refuses a finding that names an instruction the pack does not have, listing those it has', () => {
    expect(errors({ findings: [{ ...finding, instruction: 'c2' }] })).toEqual(['findings[0].instruction: "c2" is not an instruction of this pack (it has: c1, s1)']);
  });

  it('refuses a finding that names an instruction when the pack has none', () => {
    const { instructions: _none, ...without } = ctx;
    expect(errors({ findings: [{ ...finding, instruction: 'c1' }] }, without)).toEqual(['findings[0].instruction: this pack has no instructions; leave the key out']);
  });

  it('refuses a result for an unknown id, and a second result for one id', () => {
    expect(errors({ instructions: [{ id: 'x9', result: 'holds' }, { id: 'c1', result: 'holds' }, { id: 'c1', result: 'broken' }] })).toEqual([
      'instructions[0].id: "x9" is not an instruction of this pack (it has: c1, s1)',
      'instructions[2]: a second result for c1; leave one',
    ]);
  });

  it('refuses a result that is no holds, broken or unsure', () => {
    expect(errors({ instructions: [{ id: 'c1', result: 'pass' }] }).join('\n')).toContain('instructions[0].result:');
  });
});

describe('validateReviewAnswer with usability ideas', () => {
  it('takes an idea with a title, a page of the pack, its evidence and a change', () => {
    const result = validateReviewAnswer(answer({ ideas: [idea] }), ctx);
    expect(result.ok && result.answer.ideas).toEqual([idea]);
  });

  it.each([
    ['without evidence', { ...idea, evidence: undefined }],
    ['with blank evidence', { ...idea, evidence: '   ' }],
  ])('refuses an idea %s, saying what evidence is', (_name, bad) => {
    expect(errors({ ideas: [bad] })).toEqual(['ideas[0].evidence: an idea needs evidence: what is on the page, with a count, a quote or a box (1 to 500 characters)']);
  });

  it.each([
    ['a page the run does not have', '/nowhere', 'ideas[0].page: "/nowhere" is not a route of this run; write one of /, /pricing'],
    ['a route the pack did not show', '/cart', 'ideas[0].page: "/cart" is not a route of the pack; write one of /, /pricing'],
  ])('refuses %s', (_name, page, line) => {
    expect(errors({ ideas: [{ ...idea, page }] })).toContain(line);
  });

  it('refuses an unknown key of an idea', () => {
    expect(errors({ ideas: [{ ...idea, severity: 'high' }] })).toEqual(['ideas[0].severity: unknown key; take it out (accepted: title, page, evidence, suggestion)']);
  });
});

describe('the report schema', () => {
  it('keeps the instructions, the ideas and the instruction of a finding, a verdict and a run judgment', () => {
    const review = {
      reviewer: {},
      ingestedAt: '2026-12-28T10:00:00.000Z',
      findings: [{ ...finding, instruction: 'c1' }],
      judgments: [{ specId: 'p', route: '/pricing', invariant: 'Prices show the currency', verdict: 'pass', reason: 'r', instruction: 'c1' }],
      instructions: [{ id: 'c1', text: 'Prices show the currency', result: 'broken' }, { id: 's1', text: 'Formal address', route: '/pricing', result: 'unanswered', note: 'n' }],
      ideas: [idea],
    };
    const shape = ReportSchema.shape.review.unwrap();
    expect(shape.parse(review)).toEqual(review);
    const judgment = { specId: 'p', route: '/pricing', invariant: 'x', verdict: 'fail', reason: 'r', evidence: {}, instruction: 's2' };
    expect(ReportSchema.shape.judgments.element.parse(judgment)).toEqual(judgment);
  });
});
