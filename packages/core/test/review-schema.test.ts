import { describe, expect, it } from 'vitest';
import { redactDeep } from '../src/redact';
import { ReportSchema } from '../src/report-schema';
import { reviewAnswerJsonSchema, reviewAnswerSchema, validateReviewAnswer } from '../src/review-schema';

describe('the gone list of an answer', () => {
  const entry = { route: '/pricing', title: 'Pricing is misspelled' };
  const takes = (gone: unknown): boolean => reviewAnswerSchema.safeParse({ reviewer: {}, findings: [], gone }).success;

  it('takes up to 500 entries of a route and a title', () => {
    expect(takes(Array.from({ length: 500 }, () => entry))).toBe(true);
    expect(takes(Array.from({ length: 501 }, () => entry))).toBe(false);
  });

  it.each<[string, unknown]>([
    ['a title over 600 characters', { ...entry, title: 'x'.repeat(601) }],
    ['a route over 500 characters', { ...entry, route: 'x'.repeat(501) }],
    ['an empty title', { ...entry, title: '' }],
    ['another key', { ...entry, run: '20261201-080000-aaaa' }],
  ])('refuses %s', (_what, bad) => {
    expect(takes([bad])).toBe(false);
  });
});

const finding = {
  route: '/pricing',
  viewport: 375,
  category: 'wording',
  severity: 'medium',
  confidence: 'high',
  title: 'Typo in the pricing heading',
  detail: 'The heading reads "Pricng" where the nav says "Pricing".',
  evidence: 'h1: "Pricng that scales"',
  suggestion: 'Change "Pricng" to "Pricing".',
};
const { viewport: _viewport, suggestion: _suggestion, ...minimalFinding } = finding;
const valid = { reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, findings: [finding] };

/**
 * A validator for the few JSON Schema keywords the answer schema uses, written here so that the check does not
 * depend on how the schema was produced. A new keyword in the schema must fail loudly, not pass silently.
 */
const HANDLED = new Set(['$schema', 'type', 'properties', 'required', 'additionalProperties', 'enum', 'const', 'oneOf', 'anyOf', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'items', 'minimum', 'maximum']);
function jsonSchemaAccepts(schema: any, value: unknown): boolean {
  for (const key of Object.keys(schema)) if (!HANDLED.has(key)) throw new Error(`the test validator does not know the keyword "${key}"`);
  if (schema.enum !== undefined && !schema.enum.includes(value)) return false;
  if (schema.const !== undefined && value !== schema.const) return false;
  if (schema.oneOf !== undefined) return schema.oneOf.filter((branch: unknown) => jsonSchemaAccepts(branch, value)).length === 1;
  if (schema.anyOf !== undefined) return schema.anyOf.some((branch: unknown) => jsonSchemaAccepts(branch, value));
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') return false;
      if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) return false;
      return value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity);
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
    case 'array':
      if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) return false;
      return value.every((item) => jsonSchemaAccepts(schema.items, item));
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      const props: Record<string, unknown> = schema.properties ?? {};
      if ((schema.required ?? []).some((key: string) => !(key in record))) return false;
      return Object.entries(record).every(([key, item]) => {
        if (key in props) return jsonSchemaAccepts(props[key], item);
        return schema.additionalProperties !== false;
      });
    }
    default:
      throw new Error(`the test validator does not know the type "${String(schema.type)}"`);
  }
}

const judgment = { specId: 'checkout', index: 0, verdict: 'pass', reason: 'The total equals the sum of the lines.', evidence: 'total 42.00 = 40.00 + 2.00' };
const { evidence: _judgmentEvidence, ...minimalJudgment } = judgment;
const withJudgment = (over: Record<string, unknown>) => ({ ...valid, judgments: [{ ...judgment, ...over }] });
const withFinding = (over: Record<string, unknown>) => ({ ...valid, findings: [{ ...finding, ...over }] });
/** An answer whose one judgment has no `key` at all (deleted, not set to `undefined`): the JSON Schema `required` check sees a missing key. */
const withoutJudgmentKey = (key: string) => {
  const { [key]: _gone, ...rest } = judgment as Record<string, unknown>;
  return { ...valid, judgments: [rest] };
};
const withReviewed = (reviewed: unknown) => ({ ...valid, reviewed });
/** One entry of `answers`: which visual question was answered for which page (D443). */
const answered = { route: '/pricing', viewport: 375, question: 1, found: false };
const withAnswers = (over: Record<string, unknown>) => ({ ...valid, answers: [{ ...answered, ...over }] });
const withLeftOut = (entry: Record<string, unknown>) => ({ ...valid, leaveOut: [{ finding: 'answer.json#1', ...entry }] });
const without = (key: string) => {
  const { [key]: _gone, ...rest } = finding as Record<string, unknown>;
  return { ...valid, findings: [rest] };
};

const withSummary = (over: Record<string, unknown>, bullets = 1) => ({ ...valid, summary: Array.from({ length: bullets }, () => ({ text: 'Fix the form first.', findings: ['3f9a1c0b2d4e', 'answer.json#0'], ...over })) });

const CASES: Array<[string, unknown, boolean]> = [
  ['a summary', withSummary({}), true],
  ['a summary of five bullets', withSummary({}, 5), true],
  ['a summary of six bullets', withSummary({}, 6), false],
  ['a bullet of 300 characters', withSummary({ text: 'x'.repeat(300) }), true],
  ['a bullet of 301 characters', withSummary({ text: 'x'.repeat(301) }), false],
  ['an empty bullet', withSummary({ text: '' }), false],
  ['a bullet that names nothing', withSummary({ findings: [] }), false],
  ['a bullet with a count of its own', withSummary({ count: 2 }), false],
  ['a bullet that names a finding by its title', withSummary({ findings: ['The form'] }), false],
  ['a bullet that names a place without a file', withSummary({ findings: ['#0'] }), false],
  ['an id of 11 characters', withSummary({ findings: ['3f9a1c0b2d4'] }), false],
  ['a full answer', valid, true],
  ['an answer with no findings', { reviewer: {}, findings: [] }, true],
  ['a finding without viewport and suggestion', { reviewer: {}, findings: [minimalFinding] }, true],
  ['an unknown top-level key', { ...valid, extra: 1 }, false],
  ['an unknown key in a finding', withFinding({ extra: 1 }), false],
  ['an unknown key in reviewer', { ...valid, reviewer: { model: 'm', vendor: 'x' } }, false],
  ['a title of 120 characters', withFinding({ title: 'a'.repeat(120) }), true],
  ['a title of 121 characters', withFinding({ title: 'a'.repeat(121) }), false],
  ['an empty title', withFinding({ title: '' }), false],
  ['a detail of 1000 characters', withFinding({ detail: 'a'.repeat(1000) }), true],
  ['a detail of 1001 characters', withFinding({ detail: 'a'.repeat(1001) }), false],
  ['an evidence of 500 characters', withFinding({ evidence: 'a'.repeat(500) }), true],
  ['an evidence of 501 characters', withFinding({ evidence: 'a'.repeat(501) }), false],
  ['an empty evidence', withFinding({ evidence: '' }), false],
  ['a suggestion of 500 characters', withFinding({ suggestion: 'a'.repeat(500) }), true],
  ['a suggestion of 501 characters', withFinding({ suggestion: 'a'.repeat(501) }), false],
  ['200 findings', { ...valid, findings: Array.from({ length: 200 }, () => finding) }, true],
  ['201 findings', { ...valid, findings: Array.from({ length: 201 }, () => finding) }, false],
  ['a category outside the list', withFinding({ category: 'typo' }), false],
  ['category other', withFinding({ category: 'other' }), true],
  ['a severity outside the list', withFinding({ severity: 'critical' }), false],
  ['a confidence outside the list', withFinding({ confidence: 'certain' }), false],
  ['a fractional viewport', withFinding({ viewport: 375.5 }), false],
  ['a viewport of 0', withFinding({ viewport: 0 }), false],
  ['a viewport of 1', withFinding({ viewport: 1 }), true],
  ['a viewport given as text', withFinding({ viewport: '375' }), false],
  ['an empty route', withFinding({ route: '' }), false],
  ['a route of 500 characters', withFinding({ route: `/${'r'.repeat(499)}` }), true],
  ['a route of 501 characters', withFinding({ route: `/${'r'.repeat(500)}` }), false],
  ['a reviewer model of 200 characters', { ...valid, reviewer: { model: 'm'.repeat(200) } }, true],
  ['a reviewer model of 201 characters', { ...valid, reviewer: { model: 'm'.repeat(201) } }, false],
  ['a reviewer harness of 100 characters', { ...valid, reviewer: { harness: 'h'.repeat(100) } }, true],
  ['a reviewer harness of 101 characters', { ...valid, reviewer: { harness: 'h'.repeat(101) } }, false],
  ['an answer with a judgment', withJudgment({}), true],
  ['an answer with an empty judgments list', { ...valid, judgments: [] }, true],
  ['a judgment without evidence', { ...valid, judgments: [minimalJudgment] }, true],
  ['a judgment verdict fail', withJudgment({ verdict: 'fail' }), true],
  ['a judgment verdict unsure', withJudgment({ verdict: 'unsure' }), true],
  ['a judgment verdict outside the list', withJudgment({ verdict: 'maybe' }), false],
  ['a judgment verdict of the wrong case', withJudgment({ verdict: 'Pass' }), false],
  ['an unknown key in a judgment', withJudgment({ extra: 1 }), false],
  ['a judgment without specId', withoutJudgmentKey('specId'), false],
  ['a judgment without index', withoutJudgmentKey('index'), false],
  ['a judgment without verdict', withoutJudgmentKey('verdict'), false],
  ['a judgment without reason', withoutJudgmentKey('reason'), false],
  ['a judgment reason of 500 characters', withJudgment({ reason: 'a'.repeat(500) }), true],
  ['a judgment reason of 501 characters', withJudgment({ reason: 'a'.repeat(501) }), false],
  ['an empty judgment reason', withJudgment({ reason: '' }), false],
  ['a judgment evidence of 500 characters', withJudgment({ evidence: 'a'.repeat(500) }), true],
  ['a judgment evidence of 501 characters', withJudgment({ evidence: 'a'.repeat(501) }), false],
  ['an empty judgment evidence', withJudgment({ evidence: '' }), false],
  ['a judgment index of -1', withJudgment({ index: -1 }), false],
  ['a judgment index of 0', withJudgment({ index: 0 }), true],
  ['a fractional judgment index', withJudgment({ index: 0.5 }), false],
  ['a judgment index given as text', withJudgment({ index: '0' }), false],
  ['an empty judgment specId', withJudgment({ specId: '' }), false],
  ['a judgment specId of 1 character', withJudgment({ specId: 's' }), true],
  ['a judgment specId of 200 characters', withJudgment({ specId: 's'.repeat(200) }), true],
  ['a judgment specId of 201 characters', withJudgment({ specId: 's'.repeat(201) }), false],
  ['200 judgments', { ...valid, judgments: Array.from({ length: 200 }, () => judgment) }, true],
  ['201 judgments', { ...valid, judgments: Array.from({ length: 201 }, () => judgment) }, false],
  ['judgments given as an object', { ...valid, judgments: judgment }, false],
  ['an answer with no findings and a judgment (judge-only)', { reviewer: {}, findings: [], judgments: [judgment] }, true],
  ['a finding with a url', withFinding({ url: 'http://localhost:3100/p/7' }), true],
  ['a finding url of 2000 characters', withFinding({ url: 'u'.repeat(2000) }), true],
  ['a finding url of 2001 characters', withFinding({ url: 'u'.repeat(2001) }), false],
  ['an empty finding url', withFinding({ url: '' }), false],
  ['a finding url given as a number', withFinding({ url: 7 }), false],
  ['a reviewed list with one full entry', withReviewed([{ route: '/pricing', url: 'http://localhost:3100/pricing', viewports: [375, 1440] }]), true],
  ['a reviewed entry with a route only', withReviewed([{ route: '/pricing' }]), true],
  ['an empty reviewed list', withReviewed([]), true],
  ['500 reviewed entries', withReviewed(Array.from({ length: 500 }, () => ({ route: '/pricing' }))), true],
  ['501 reviewed entries', withReviewed(Array.from({ length: 501 }, () => ({ route: '/pricing' }))), false],
  ['an unknown key in a reviewed entry', withReviewed([{ route: '/pricing', extra: 1 }]), false],
  ['a reviewed entry without a route', withReviewed([{ url: 'http://localhost:3100/pricing' }]), false],
  ['an empty reviewed route', withReviewed([{ route: '' }]), false],
  ['a reviewed route of 500 characters', withReviewed([{ route: `/${'r'.repeat(499)}` }]), true],
  ['a reviewed route of 501 characters', withReviewed([{ route: `/${'r'.repeat(500)}` }]), false],
  ['a reviewed url of 2000 characters', withReviewed([{ route: '/pricing', url: 'u'.repeat(2000) }]), true],
  ['a reviewed url of 2001 characters', withReviewed([{ route: '/pricing', url: 'u'.repeat(2001) }]), false],
  ['an empty reviewed url', withReviewed([{ route: '/pricing', url: '' }]), false],
  ['10 reviewed viewports', withReviewed([{ route: '/pricing', viewports: Array.from({ length: 10 }, (_, i) => 300 + i) }]), true],
  ['11 reviewed viewports', withReviewed([{ route: '/pricing', viewports: Array.from({ length: 11 }, (_, i) => 300 + i) }]), false],
  ['a fractional reviewed viewport', withReviewed([{ route: '/pricing', viewports: [375.5] }]), false],
  ['a reviewed viewport of 0', withReviewed([{ route: '/pricing', viewports: [0] }]), false],
  ['a reviewed viewport given as text', withReviewed([{ route: '/pricing', viewports: ['375'] }]), false],
  ['reviewed given as an object', { ...valid, reviewed: { route: '/pricing' } }, false],
  ['a finding without evidence', without('evidence'), false],
  ['an answer without reviewer', { findings: [] }, false],
  ['an answer without findings', { reviewer: {} }, false],
  ['a text instead of an answer', 'looks fine', false],
  ['null', null, false],
  ['an answer to a visual question', withAnswers({}), true],
  ['an empty answers list', { ...valid, answers: [] }, true],
  ['question 10', withAnswers({ question: 10 }), true],
  ['question 11', withAnswers({ question: 11 }), false],
  ['question 0', withAnswers({ question: 0 }), false],
  ['a fractional question', withAnswers({ question: 1.5 }), false],
  ['found given as text', withAnswers({ found: 'no' }), false],
  ['an answer entry without found', { ...valid, answers: [{ route: '/pricing', viewport: 375, question: 1 }] }, false],
  ['an unknown key in an answer entry', withAnswers({ note: 'x' }), false],
  ['an answer entry with a viewport of 0', withAnswers({ viewport: 0 }), false],
  ['an answer entry with an empty route', withAnswers({ route: '' }), false],
  ['answers given as an object', { ...valid, answers: answered }, false],
  ['an answer for a page, with no viewport (once per page)', { ...valid, answers: [{ route: '/pricing', question: 1, found: true }] }, true],
  // D555: a finding is left out as wrong or as a repeat, and for no other reason
  ['`leaveOut`: wrong, with what was checked', withLeftOut({ kind: 'wrong', checked: 'the menu opens on hover' }), true],
  ['`leaveOut`: a repeat of a finding of a file', withLeftOut({ kind: 'repeat', of: 'visual-answer-1.json#0' }), true],
  ['`leaveOut`: a repeat of a code finding', withLeftOut({ kind: 'repeat', of: '3f9a1c0b2d4e' }), true],
  ['`leaveOut`: a repeat of a known finding of an earlier run', withLeftOut({ kind: 'repeat', of: { route: '/a', title: 'The menu covers the title' } }), true],
  ['`leaveOut`: a repeat of a known finding with no title', withLeftOut({ kind: 'repeat', of: { route: '/a' } }), false],
  ['`leaveOut`: the form of 0.6.0, a reason alone', withLeftOut({ why: 'taste' }), false],
  ['`leaveOut`: another kind', withLeftOut({ kind: 'taste', checked: 'x' }), false],
  ['`leaveOut`: wrong with nothing checked', withLeftOut({ kind: 'wrong' }), false],
  ['`leaveOut`: wrong with an empty text', withLeftOut({ kind: 'wrong', checked: '' }), false],
  ['`leaveOut`: a repeat of nothing named', withLeftOut({ kind: 'repeat' }), false],
  ['`leaveOut`: a repeat of what is no finding', withLeftOut({ kind: 'repeat', of: 'the other one' }), false],
  ['`leaveOut`: both forms at once', withLeftOut({ kind: 'wrong', checked: 'x', of: 'answer.json#0' }), false],
];

describe('reviewAnswerSchema', () => {
  it.each(CASES)('gives the expected verdict for %s', (_name, sample, expected) => {
    expect(reviewAnswerSchema.safeParse(sample).success).toBe(expected);
  });

  it('keeps every field of a valid answer', () => {
    expect(reviewAnswerSchema.parse(valid)).toEqual(valid);
  });
});

describe('reviewAnswerJsonSchema', () => {
  const jsonSchema = reviewAnswerJsonSchema();

  it.each(CASES)('gives the same verdict as the zod schema for %s', (_name, sample, expected) => {
    expect(jsonSchemaAccepts(jsonSchema, sample)).toBe(expected);
  });

  it('is plain JSON that survives a round trip', () => {
    expect(JSON.parse(JSON.stringify(jsonSchema))).toEqual(jsonSchema);
  });

  it('closes every object and lists the categories', () => {
    const text = JSON.stringify(jsonSchema);
    // the answer, the reviewer, a finding, a judgment, a reviewed entry, an answered visual question, a `gone` entry, both kinds of `leaveOut`, the known finding one of them names, a bullet of the summary, an entry of `fixes`, the result of an instruction and a usability idea
    expect(text.match(/"additionalProperties":false/g)).toHaveLength(14);
    expect(text).toContain('"enum":["wording","visual","layout","ux","content","consistency","accessibility","other"]');
  });
});

describe('the review stored in a report', () => {
  it('keeps the summary, whatever its length: the limits are those of the answer', () => {
    const summary = [{ text: 'x'.repeat(400), findings: ['3f9a1c0b2d4e'], review: [0] }];
    expect(ReportSchema.shape.review.parse({ reviewer: {}, ingestedAt: '2026-12-10T09:00:00.000Z', findings: [], summary })?.summary).toEqual(summary);
  });

  const stored = { reviewer: { model: 'm' }, ingestedAt: '2026-12-10T09:00:00.000Z', findings: [{ ...finding, addedByANewerWriter: 1 }] };

  it('drops a key it does not know, like the rest of the report, instead of rejecting the report', () => {
    const parsed = ReportSchema.shape.review.parse(stored);
    expect(parsed?.findings).toEqual([finding]);
  });

  it('still rejects a finding whose known fields are wrong (positive control for the stripped key)', () => {
    expect(ReportSchema.shape.review.safeParse({ ...stored, findings: [{ ...finding, category: 'typo' }] }).success).toBe(false);
  });

  // D233: the answer file has the length limits, the stored review reads leniently, so a hand-edited report or one from a
  // newer writer with longer limits still parses and `review` keeps working on the run
  it.each([
    ['a title of 2,000 characters', { title: 'T'.repeat(2000) }],
    ['a detail of 5,000 characters', { detail: 'D'.repeat(5000) }],
    ['an evidence of 5,000 characters', { evidence: 'E'.repeat(5000) }],
    ['a suggestion of 5,000 characters', { suggestion: 'S'.repeat(5000) }],
    ['a route of 5,000 characters', { route: `/${'r'.repeat(4999)}` }],
    ['an empty title', { title: '' }],
  ])('parses a stored review whose finding has %s', (_name, over) => {
    const parsed = ReportSchema.shape.review.parse({ ...stored, findings: [{ ...finding, ...over }] });
    expect(parsed?.findings[0]).toMatchObject(over);
  });

  it('keeps the url of a stored finding, whatever its length, and reads a finding without one', () => {
    const url = `http://localhost:3100/p/${'x'.repeat(2500)}`;
    expect(ReportSchema.shape.review.parse({ ...stored, findings: [{ ...finding, url }] })?.findings[0]).toMatchObject({ url });
    expect(ReportSchema.shape.review.parse({ ...stored, findings: [finding] })?.findings[0]).not.toHaveProperty('url');
  });

  // the report page reads the stored review through this schema, which drops what it does not know
  it('keeps the loss of a stored finding', () => {
    const loss = 'A visitor cannot read the price.';
    expect(ReportSchema.shape.review.parse({ ...stored, findings: [{ ...finding, loss }] })?.findings[0]).toMatchObject({ loss });
  });

  it('stays strict for an answer that is being ingested', () => {
    expect(reviewAnswerSchema.safeParse({ reviewer: {}, findings: stored.findings }).success).toBe(false);
  });

  describe('kind and coverage (D314)', () => {
    const coverage = {
      offered: [{ route: '/d', urls: ['http://localhost:3100/d'] }],
      widths: [375, 1440],
      runWidths: [375, 768, 1440],
      notReviewable: ['/gone'],
      leftOut: ['/a'],
      leftOutMore: 3,
      reviewed: [{ route: '/d', url: 'http://localhost:3100/d', viewports: [375] }, { route: '/c' }],
    };
    const parse = (over: Record<string, unknown>) => ReportSchema.shape.review.safeParse({ ...stored, ...over });

    it('keeps the kind and every field of the coverage', () => {
      expect(parse({ kind: 'pages', coverage })).toMatchObject({ success: true, data: { kind: 'pages', coverage } });
      expect(parse({ kind: 'judge-only' })).toMatchObject({ success: true, data: { kind: 'judge-only' } });
    });

    it('reads a review written before 0.3.0, with neither key, and adds neither', () => {
      const parsed = ReportSchema.shape.review.parse(stored);
      expect(parsed).not.toHaveProperty('kind');
      expect(parsed).not.toHaveProperty('coverage');
    });

    it('reads a coverage without reviewed, and drops a key it does not know', () => {
      const { reviewed: _r, ...bare } = coverage;
      const parsed = ReportSchema.shape.review.parse({ ...stored, coverage: { ...bare, addedByANewerWriter: 1 } });
      expect(parsed?.coverage).toEqual(bare);
    });

    it('rejects a kind outside the list and a coverage that lacks a field (positive control)', () => {
      expect(parse({ kind: 'both' }).success).toBe(false);
      const { leftOutMore: _m, ...short } = coverage;
      expect(parse({ coverage: short }).success).toBe(false);
    });
  });

  describe('judgments', () => {
    const storedJudgment = { specId: 'checkout', route: '/checkout', invariant: 'The total equals the sum of the lines', verdict: 'fail', reason: 'Shipping is missing.', evidence: 'total 40.00' };
    const parse = (judgments: unknown) => ReportSchema.shape.review.safeParse({ ...stored, judgments });

    it('keeps a stored judgment with every field', () => {
      expect(parse([storedJudgment])).toMatchObject({ success: true, data: { judgments: [storedJudgment] } });
    });

    it('keeps a review that has no judgments key as it was (no key added)', () => {
      const parsed = ReportSchema.shape.review.parse(stored);
      expect(parsed).not.toHaveProperty('judgments');
    });

    it('reads a stored judgment without evidence', () => {
      const { evidence: _e, ...bare } = storedJudgment;
      expect(parse([bare])).toMatchObject({ success: true, data: { judgments: [bare] } });
    });

    it('drops a key it does not know in a stored judgment', () => {
      expect(parse([{ ...storedJudgment, addedByANewerWriter: 1 }])).toMatchObject({ success: true, data: { judgments: [storedJudgment] } });
    });

    it.each([
      ['a reason of 5,000 characters', { reason: 'R'.repeat(5000) }],
      ['an evidence of 5,000 characters', { evidence: 'E'.repeat(5000) }],
      ['an invariant of 5,000 characters', { invariant: 'I'.repeat(5000) }],
      ['an empty reason', { reason: '' }],
      ['an empty route', { route: '' }],
    ])('parses a stored judgment with %s (no limits on the stored review)', (_name, over) => {
      expect(parse([{ ...storedJudgment, ...over }])).toMatchObject({ success: true, data: { judgments: [{ ...storedJudgment, ...over }] } });
    });

    it('still rejects a verdict outside the list (positive control for the lenient fields)', () => {
      expect(parse([{ ...storedJudgment, verdict: 'maybe' }]).success).toBe(false);
    });

    it('still requires the findings of a review that has judgments', () => {
      const { findings: _f, ...noFindings } = stored;
      expect(ReportSchema.shape.review.safeParse({ ...noFindings, judgments: [storedJudgment] }).success).toBe(false);
    });
  });
});

describe('validateReviewAnswer', () => {
  const ctx = { routes: ['/pricing', '/about'], widths: [375, 1440], invariants: [] };

  it('accepts a valid answer and returns it unchanged', () => {
    expect(validateReviewAnswer(valid, ctx)).toEqual({ ok: true, answer: valid });
  });

  it('checks that an answered question names a page of the run, once', () => {
    const answer = {
      reviewer: {},
      findings: [],
      answers: [answered, { ...answered, route: '/nowhere' }, { ...answered, viewport: 768 }, { ...answered, found: true }, { ...answered, question: 2 }],
    };
    expect(validateReviewAnswer(answer, ctx)).toEqual({
      ok: false,
      errors: [
        'answers[1].route: "/nowhere" is not a route of this run',
        'answers[2].viewport: 768 is not a width of this run (widths: 375, 1440)',
        'answers[3]: a second answer for /pricing at 375 px, question 1; leave one',
      ],
    });
  });

  // a page the reviewer was never shown must not count as one that has the fault
  it('refuses in alsoOn a route of the run that the pack does not hold, and takes it when the pack holds no route', () => {
    const answer = { reviewer: {}, findings: [{ ...minimalFinding, route: '/pricing', alsoOn: ['/about'] }] };
    const held = (routes: string[]) => ({ ...ctx, pack: { routes: routes.map((route) => ({ route, urls: [] })), widths: [375] } });
    expect(validateReviewAnswer(answer, held(['/pricing']))).toEqual({ ok: false, errors: ['findings[0].alsoOn[0]: "/about" is not a route of the pack; write one of /pricing'] });
    expect(validateReviewAnswer(answer, held(['/pricing', '/about'])).ok).toBe(true);
    // a pack of invariants only holds no route
    expect(validateReviewAnswer(answer, held([])).ok).toBe(true);
  });

  it('takes one answer per page and question when no viewport is named, and refuses a second', () => {
    const page = { route: '/pricing', question: 1, found: false };
    const answer = { reviewer: {}, findings: [], answers: [page, { ...page, route: '/about' }, { ...page, question: 2 }, { ...page, found: true }] };
    expect(validateReviewAnswer(answer, ctx)).toEqual({ ok: false, errors: ['answers[3]: a second answer for /pricing, question 1; leave one'] });
  });

  it('keeps the page answers of a stored review', () => {
    const stored = { reviewer: {}, ingestedAt: '2026-12-23T00:00:00.000Z', findings: [], pageAnswers: [{ route: '/pricing', question: 3, found: true }] };
    expect(ReportSchema.shape.review.parse(stored)?.pageAnswers).toEqual(stored.pageAnswers);
  });

  it('with partial, asks no verdict of one file of several, and still checks the ones it has', () => {
    const invariants = [{ specId: 'x', count: 2 }];
    const only = { specId: 'x', index: 1, verdict: 'pass', reason: 'The total is right.' };
    expect(validateReviewAnswer({ reviewer: {}, findings: [] }, { ...ctx, invariants, partial: true }).ok).toBe(true);
    expect(validateReviewAnswer({ reviewer: {}, findings: [], judgments: [only, { ...only, index: 2 }] }, { ...ctx, invariants, partial: true })).toEqual({
      ok: false,
      errors: ['judgments[1].index: 2 is out of range (spec x has 2 invariants: 0 to 1)'],
    });
  });

  it('accepts a finding with no viewport', () => {
    expect(validateReviewAnswer({ reviewer: {}, findings: [minimalFinding] }, ctx)).toEqual({ ok: true, answer: { reviewer: {}, findings: [minimalFinding] } });
  });

  it('names the JSON path of an unknown key', () => {
    expect(validateReviewAnswer(withFinding({ extra: 1 }), ctx)).toEqual({ ok: false, errors: [expect.stringMatching(/^findings\[0\]\.extra: unknown key; take it out \(accepted: route, .*suggestion.*\)$/)] });
  });

  it('names the JSON path of an unknown top-level key', () => {
    expect(validateReviewAnswer({ ...valid, verdict: 'ok' }, ctx)).toEqual({ ok: false, errors: [expect.stringMatching(/^verdict: unknown key; take it out \(accepted: reviewer, findings, judgments, .*\)$/)] });
  });

  // D348: the version a page shows, under the same allowlist as every other source of `run.app`
  describe('appVersion', () => {
    const rule = 'appVersion: must be 1 to 64 characters from letters, digits, ".", "_", "+" and "-", starting with a letter or a digit';
    const errors = (raw: unknown): string[] => {
      const r = validateReviewAnswer(raw, ctx);
      return r.ok ? [] : r.errors;
    };

    it('accepts appVersion beside findings and reviewed, and returns it unchanged', () => {
      const answer = { reviewer: {}, findings: [], reviewed: [{ route: '/pricing' }], appVersion: '2.14.0' };
      expect(validateReviewAnswer(answer, { ...ctx, pack: { routes: [{ route: '/pricing', urls: [] }], widths: [375] } })).toEqual({ ok: true, answer });
    });

    it.each([['2.14 beta'], [''], ['x'.repeat(65)], [214], ['<b>1</b>'], ['.1'], ['1.0\u001b[31m'], [null]])('refuses appVersion %j with the one rule line', (value) => {
      expect(errors({ reviewer: {}, findings: [], appVersion: value })).toEqual([rule]);
    });

    it('accepts the longest version (64 characters) and refuses one more (boundary)', () => {
      expect(validateReviewAnswer({ reviewer: {}, findings: [], appVersion: 'a'.repeat(64) }, ctx).ok).toBe(true);
      expect(errors({ reviewer: {}, findings: [], appVersion: 'a'.repeat(65) })).toEqual([rule]);
    });

    it('sorts the appVersion line with the top-level problems, before the problems of a finding', () => {
      const bad = { ...minimalFinding, category: 'typo' };
      expect(errors({ reviewer: {}, findings: [bad], appVersion: 'a b' })).toEqual([rule, expect.stringMatching(/^findings\[0\]\.category: /)]);
    });

    it('shows appVersion in the JSON Schema, optional, with the same verdicts as the zod schema', () => {
      const schema = reviewAnswerJsonSchema() as { properties: Record<string, unknown>; required: string[] };
      expect(Object.keys(schema.properties)).toContain('appVersion');
      expect(schema.required).not.toContain('appVersion');
      expect(jsonSchemaAccepts(schema, { reviewer: {}, findings: [], appVersion: '2.14.0' })).toBe(true);
      expect(jsonSchemaAccepts(schema, { reviewer: {}, findings: [], appVersion: '2.14 beta' })).toBe(false);
    });
  });

  it('names the JSON path of a bad category and lists the accepted ones', () => {
    const r = validateReviewAnswer(withFinding({ category: 'typo' }), ctx);
    expect(r).toMatchObject({ ok: false });
    const errors = (r as { errors: string[] }).errors;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^findings\[0\]\.category: /);
    expect(errors[0]).toContain('wording');
    expect(errors[0]).toContain('accessibility');
  });

  it('gives one error for 201 findings', () => {
    const r = validateReviewAnswer({ ...valid, findings: Array.from({ length: 201 }, () => finding) }, ctx);
    expect(r).toMatchObject({ ok: false });
    const errors = (r as { errors: string[] }).errors;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^findings: /);
    expect(errors[0]).toContain('200');
  });

  it('accepts 200 findings', () => {
    expect(validateReviewAnswer({ ...valid, findings: Array.from({ length: 200 }, () => finding) }, ctx)).toMatchObject({ ok: true });
  });

  it('rejects a route that is not in the run and lists the routes of the run', () => {
    expect(validateReviewAnswer(withFinding({ route: '/nowhere' }), ctx)).toEqual({
      ok: false,
      errors: ['routes of this run: /pricing, /about', 'findings[0].route: "/nowhere" is not a route of this run'],
    });
  });

  it('lists the routes of the run once, however many findings name a bad route', () => {
    const answer = { ...valid, findings: [{ ...finding, route: '/a' }, finding, { ...finding, route: '/b' }, { ...finding, route: '/c' }] };
    expect(validateReviewAnswer(answer, ctx)).toEqual({
      ok: false,
      errors: [
        'routes of this run: /pricing, /about',
        'findings[0].route: "/a" is not a route of this run',
        'findings[2].route: "/b" is not a route of this run',
        'findings[3].route: "/c" is not a route of this run',
      ],
    });
  });

  it('lists no routes line when no route is wrong', () => {
    const r = validateReviewAnswer(withFinding({ viewport: 768 }), ctx);
    expect((r as { errors: string[] }).errors.some((x) => x.startsWith('routes of this run'))).toBe(false);
  });

  it('lists 20 routes and counts the rest', () => {
    const routes = Array.from({ length: 21 }, (_, i) => `/r${String(i).padStart(2, '0')}`);
    const r = validateReviewAnswer(withFinding({ route: '/nowhere' }), { routes, widths: [375], invariants: [] });
    expect((r as { errors: string[] }).errors[0]).toBe(`routes of this run: ${routes.slice(0, 20).join(', ')}, and 1 more`);
  });

  it('lists exactly 20 routes with no "more" when the run has 20', () => {
    const routes = Array.from({ length: 20 }, (_, i) => `/r${String(i).padStart(2, '0')}`);
    const r = validateReviewAnswer(withFinding({ route: '/nowhere' }), { routes, widths: [375], invariants: [] });
    expect((r as { errors: string[] }).errors[0]).toBe(`routes of this run: ${routes.join(', ')}`);
  });

  it('says there are no routes when the run has none', () => {
    const r = validateReviewAnswer(withFinding({ route: '/nowhere' }), { routes: [], widths: [375], invariants: [] });
    expect((r as { errors: string[] }).errors).toEqual(['routes of this run: none', 'findings[0].route: "/nowhere" is not a route of this run']);
  });

  it('rejects a viewport that is not a width of the run and lists the widths', () => {
    expect(validateReviewAnswer(withFinding({ viewport: 768 }), ctx)).toEqual({
      ok: false,
      errors: ['findings[0].viewport: 768 is not a width of this run (widths: 375, 1440)'],
    });
  });

  it('reports several problems at once, in finding order', () => {
    const answer = { ...valid, findings: [{ ...finding, route: '/nowhere' }, finding, { ...finding, viewport: 768, severity: 'critical' }] };
    const r = validateReviewAnswer(answer, ctx);
    expect(r).toMatchObject({ ok: false });
    const errors = (r as { errors: string[] }).errors;
    expect(errors).toHaveLength(4);
    expect(errors[0]).toBe('routes of this run: /pricing, /about');
    expect(errors[1]).toMatch(/^findings\[0\]\.route: /);
    expect(errors.some((x) => x.startsWith('findings[2].severity: '))).toBe(true);
    expect(errors.some((x) => x.startsWith('findings[2].viewport: '))).toBe(true);
  });

  it('does not check routes or widths of a finding that already failed the shape', () => {
    // a non-string route is a shape error, not also an unknown route
    const r = validateReviewAnswer(withFinding({ route: 5 }), ctx);
    expect((r as { errors: string[] }).errors).toHaveLength(1);
    expect((r as { errors: string[] }).errors[0]).toMatch(/^findings\[0\]\.route: /);
  });

  it.each([['looks fine'], [null], [[]]])('rejects %j as not an object', (raw) => {
    const r = validateReviewAnswer(raw, ctx);
    expect(r).toMatchObject({ ok: false });
    expect((r as { errors: string[] }).errors.length).toBeGreaterThan(0);
  });

  it('names a missing required key', () => {
    const r = validateReviewAnswer({ reviewer: {} }, ctx);
    expect(r).toMatchObject({ ok: false });
    expect((r as { errors: string[] }).errors).toEqual([expect.stringMatching(/^findings: /)]);
  });

  describe('the URLs and the reviewed list, against the pack', () => {
    const base = 'http://localhost:3100';
    const pctx = {
      routes: ['/p/[id]', '/a'],
      widths: [375, 1440],
      invariants: [],
      pack: { routes: [{ route: '/p/[id]', urls: [`${base}/p/1`, `${base}/p/7`] }], widths: [375, 1440] },
    };
    const found = (over: Record<string, unknown>) => ({ ...finding, route: '/p/[id]', ...over });
    const errorsOf = (raw: unknown, c: Parameters<typeof validateReviewAnswer>[1] = pctx) => {
      const r = validateReviewAnswer(raw, c);
      expect(r.ok).toBe(false);
      return (r as { errors: string[] }).errors;
    };

    it('accepts a finding whose url the pack offered, and a reviewed list, and returns them', () => {
      const answer = {
        reviewer: {},
        findings: [found({ url: `${base}/p/7` })],
        reviewed: [{ route: '/p/[id]', url: `${base}/p/7`, viewports: [375] }],
      };
      expect(validateReviewAnswer(answer, pctx)).toEqual({ ok: true, answer });
    });

    it('accepts any of the urls the pack offered for the route, not only the first', () => {
      expect(validateReviewAnswer({ reviewer: {}, findings: [found({ url: `${base}/p/1` }), found({ url: `${base}/p/7` })] }, pctx).ok).toBe(true);
    });

    it('accepts a reviewed entry that names a route only', () => {
      expect(validateReviewAnswer({ reviewer: {}, findings: [], reviewed: [{ route: '/p/[id]' }] }, pctx).ok).toBe(true);
    });

    it.each([
      ['a finding url the pack did not offer', { findings: [found({ url: `${base}/p/999` })] }, `findings[0].url: not a URL the pack offered for route /p/[id]; write one of ${base}/p/1, ${base}/p/7, or leave "url" out`],
      ['a finding url offered for another route', { findings: [found({ route: '/a', url: `${base}/p/7` })] }, 'findings[0].url: not a URL the pack offered for route /a; leave "url" out'],
      ['a reviewed route that is not a route of the pack', { reviewed: [{ route: '/a' }] }, 'reviewed[0].route: not a route of the pack; write one of /p/[id]'],
      ['a reviewed url the pack did not offer', { reviewed: [{ route: '/p/[id]', url: `${base}/p/999` }] }, `reviewed[0].url: not a URL the pack offered for route /p/[id]; write one of ${base}/p/1, ${base}/p/7, or leave "url" out`],
      ['a reviewed viewport that is not a width of the pack', { reviewed: [{ route: '/p/[id]', viewports: [375, 768] }] }, 'reviewed[0].viewports[1]: not a width of the pack (375, 1440)'],
    ])('refuses %s, with exactly one error', (_name, part, message) => {
      expect(errorsOf({ reviewer: {}, findings: [], ...part })).toEqual([message]);
    });

    it('gives the url error once per finding and keeps finding order', () => {
      const answer = { reviewer: {}, findings: [found({ url: `${base}/x` }), found({}), found({ url: `${base}/y` })] };
      expect(errorsOf(answer)).toEqual([
        `findings[0].url: not a URL the pack offered for route /p/[id]; write one of ${base}/p/1, ${base}/p/7, or leave "url" out`,
        `findings[2].url: not a URL the pack offered for route /p/[id]; write one of ${base}/p/1, ${base}/p/7, or leave "url" out`,
      ]);
    });

    it('lists the url problems of findings before those of the reviewed list, then the verdict problems', () => {
      const jctx = { ...pctx, invariants: [{ specId: 'x', count: 1 }] };
      const answer = {
        reviewer: {},
        findings: [found({ url: `${base}/x` })],
        reviewed: [{ route: '/a' }],
        judgments: [],
      };
      expect(errorsOf(answer, jctx)).toEqual([
        `findings[0].url: not a URL the pack offered for route /p/[id]; write one of ${base}/p/1, ${base}/p/7, or leave "url" out`,
        'reviewed[0].route: not a route of the pack; write one of /p/[id]',
        'judgments: no verdict for spec x invariant 0; add one, "unsure" when you cannot tell',
      ]);
    });

    it('does not also report a url for a finding whose route is already wrong', () => {
      expect(errorsOf({ reviewer: {}, findings: [found({ route: '/nowhere', url: `${base}/p/7` })] })).toEqual([
        'routes of this run: /p/[id], /a',
        'findings[0].route: "/nowhere" is not a route of this run',
      ]);
    });

    it('does not check the url of a finding that already failed the shape', () => {
      const errors = errorsOf({ reviewer: {}, findings: [found({ url: 7 })] });
      expect(errors).toEqual([expect.stringMatching(/^findings\[0\]\.url: /)]);
    });

    it('refuses a reviewed list of 501 entries and a url of 2001 characters, each with its path', () => {
      const many = { reviewer: {}, findings: [], reviewed: Array.from({ length: 501 }, () => ({ route: '/p/[id]' })) };
      expect(errorsOf(many)).toEqual([expect.stringMatching(/^reviewed: .*500/)]);
      const long = { reviewer: {}, findings: [found({ url: `${base}/p/${'x'.repeat(2001)}` })] };
      expect(errorsOf(long)).toEqual([expect.stringMatching(/^findings\[0\]\.url: /)]);
    });

    it('lists every problem of a reviewed entry in one pass', () => {
      expect(errorsOf({ reviewer: {}, findings: [], reviewed: [{ route: '/p/[id]', url: `${base}/p/999`, viewports: [768, 1440, 900] }] })).toEqual([
        `reviewed[0].url: not a URL the pack offered for route /p/[id]; write one of ${base}/p/1, ${base}/p/7, or leave "url" out`,
        'reviewed[0].viewports[0]: not a width of the pack (375, 1440)',
        'reviewed[0].viewports[2]: not a width of the pack (375, 1440)',
      ]);
    });

    it('says there is no pack when the answer names a url and the context has none', () => {
      const message = 'the answer names url or reviewed, and this run has no review pack; run smokejumper review <run> first';
      expect(errorsOf({ reviewer: {}, findings: [found({ url: `${base}/p/7` })] }, { ...pctx, pack: undefined })).toEqual([message]);
      expect(errorsOf({ reviewer: {}, findings: [], reviewed: [{ route: '/p/[id]' }] }, { ...pctx, pack: undefined })).toEqual([message]);
    });

    it('an answer without url or reviewed validates exactly as in 0.2 when there is no pack', () => {
      const answer = { reviewer: {}, findings: [found({})] };
      expect(validateReviewAnswer(answer, { ...pctx, pack: undefined })).toEqual({ ok: true, answer });
      // an empty list names nothing
      expect(validateReviewAnswer({ ...answer, reviewed: [] }, { ...pctx, pack: undefined }).ok).toBe(true);
    });

    it('a pack with no routes (judge-only) offers no url and no route', () => {
      const judgeOnly = { ...pctx, pack: { routes: [], widths: [] } };
      expect(errorsOf({ reviewer: {}, findings: [], reviewed: [{ route: '/p/[id]' }] }, judgeOnly)).toEqual(['reviewed[0].route: not a route of the pack; it holds none: leave the entry out']);
    });
  });

  describe('judgments', () => {
    const jctx ={ ...ctx, invariants: [{ specId: 'x', count: 2 }, { specId: 'y', count: 1 }] };
    const verdict = (specId: string, index: number, over: Record<string, unknown> = {}) => ({ specId, index, verdict: 'pass', reason: 'Looks right.', ...over });
    const full = [verdict('x', 0), verdict('x', 1), verdict('y', 0)];
    const answerWith = (judgments: unknown[], findings: unknown[] = []) => ({ reviewer: {}, findings, judgments });
    const errorsOf = (raw: unknown, c = jctx) => {
      const r = validateReviewAnswer(raw, c);
      expect(r.ok).toBe(false);
      return (r as { errors: string[] }).errors;
    };

    it('accepts a verdict for every invariant of the pack and returns the answer unchanged', () => {
      const answer = answerWith(full);
      expect(validateReviewAnswer(answer, jctx)).toEqual({ ok: true, answer });
    });

    it('accepts a judge-only answer: no findings and a verdict for every invariant', () => {
      expect(validateReviewAnswer(answerWith(full, []), jctx)).toMatchObject({ ok: true });
    });

    it('accepts the verdicts in any order', () => {
      expect(validateReviewAnswer(answerWith([full[2], full[1], full[0]]), jctx)).toMatchObject({ ok: true });
    });

    it('names a spec that is not in the pack', () => {
      expect(errorsOf(answerWith([...full, verdict('zzz', 0)]))).toEqual(['judgments[3].specId: "zzz" is not a spec of this pack (it has: x, y)']);
    });

    it('names an index out of range, with how many invariants the spec has', () => {
      expect(errorsOf(answerWith([verdict('x', 0), verdict('x', 3), verdict('y', 0)]))).toEqual([
        'judgments[1].index: 3 is out of range (spec x has 2 invariants: 0 to 1)',
        'judgments: no verdict for spec x invariant 1; add one, "unsure" when you cannot tell',
      ]);
    });

    it('says "1 invariant" for a spec that has one', () => {
      expect(errorsOf(answerWith([...full, verdict('y', 1)]))).toEqual(['judgments[3].index: 1 is out of range (spec y has 1 invariant: 0)']);
    });

    it('names a second verdict for the same invariant, at the later one', () => {
      expect(errorsOf(answerWith([...full, verdict('x', 0, { verdict: 'fail' })]))).toEqual(['judgments[3]: a second verdict for spec x invariant 0; leave one']);
    });

    it('names every missing verdict, one line each, in spec then index order', () => {
      expect(errorsOf(answerWith([verdict('x', 0)]))).toEqual(['judgments: no verdict for spec x invariant 1; add one, "unsure" when you cannot tell', 'judgments: no verdict for spec y invariant 0; add one, "unsure" when you cannot tell']);
    });

    it('lists every invariant as missing when the answer has no judgments key', () => {
      expect(errorsOf({ reviewer: {}, findings: [] })).toEqual([
        'judgments: no verdict for spec x invariant 0; add one, "unsure" when you cannot tell',
        'judgments: no verdict for spec x invariant 1; add one, "unsure" when you cannot tell',
        'judgments: no verdict for spec y invariant 0; add one, "unsure" when you cannot tell',
      ]);
    });

    it('lists every invariant as missing for an empty judgments list', () => {
      expect(errorsOf(answerWith([]))).toHaveLength(3);
    });

    it('says the pack has no invariants when a verdict comes with none to judge', () => {
      expect(errorsOf(answerWith([verdict('x', 0)]), { ...ctx, invariants: [] })).toEqual(['judgments: this pack has no invariants to judge; leave the key out']);
    });

    it('accepts an answer with no judgments when the pack has no invariants', () => {
      expect(validateReviewAnswer(valid, ctx)).toMatchObject({ ok: true });
    });

    it('gives the shape problems of a verdict with the JSON path', () => {
      expect(errorsOf(answerWith([verdict('x', 0, { verdict: 'maybe', extra: 1 }), verdict('x', 1), verdict('y', 0)]))).toEqual([
        expect.stringMatching(/^judgments\[0\]\.verdict: .*pass.*fail.*unsure/),
        'judgments[0].extra: unknown key; take it out (accepted: specId, index, verdict, reason, evidence)',
      ]);
    });

    it('counts a verdict with a bad reason as given, so it is not also reported missing', () => {
      expect(errorsOf(answerWith([verdict('x', 0, { reason: '' }), verdict('x', 1), verdict('y', 0)]))).toEqual([expect.stringMatching(/^judgments\[0\]\.reason: /)]);
    });

    it('does not check the specId or index of a verdict that failed the shape', () => {
      const errors = errorsOf(answerWith([...full, { specId: 5, index: 'a', verdict: 'pass', reason: 'r' }]));
      expect(errors).toHaveLength(2);
      expect(errors[0]).toMatch(/^judgments\[3\]\.specId: /);
      expect(errors[1]).toMatch(/^judgments\[3\]\.index: /);
    });

    it('gives one error for 201 judgments', () => {
      const big = { ...ctx, invariants: [{ specId: 'x', count: 201 }] };
      const errors = errorsOf(answerWith(Array.from({ length: 201 }, (_, i) => verdict('x', i))), big);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^judgments: /);
      expect(errors[0]).toContain('200');
    });

    it('lists findings problems first, then the verdict problems by index, then the missing verdicts last', () => {
      const answer = {
        reviewer: {},
        findings: [{ ...finding, route: '/nowhere' }],
        judgments: [verdict('x', 0), verdict('x', 7), verdict('nope', 0, { reason: '' }), verdict('x', 0)],
      };
      expect(errorsOf(answer)).toEqual([
        'routes of this run: /pricing, /about',
        'findings[0].route: "/nowhere" is not a route of this run',
        'judgments[1].index: 7 is out of range (spec x has 2 invariants: 0 to 1)',
        expect.stringMatching(/^judgments\[2\]\.reason: /),
        'judgments[2].specId: "nope" is not a spec of this pack (it has: x, y)',
        'judgments[3]: a second verdict for spec x invariant 0; leave one',
        'judgments: no verdict for spec x invariant 1; add one, "unsure" when you cannot tell',
        'judgments: no verdict for spec y invariant 0; add one, "unsure" when you cannot tell',
      ]);
    });

    it('keeps top-level problems first, before the findings', () => {
      expect(errorsOf({ ...answerWith(full), verdict: 'ok', findings: [{ ...finding, severity: 'critical' }] })).toEqual([
        expect.stringMatching(/^verdict: unknown key; take it out \(accepted: reviewer, findings, judgments, .*\)$/),
        expect.stringMatching(/^findings\[0\]\.severity: /),
      ]);
    });

    // D233 (7): the CLI redacts before it validates, so a text that redaction lengthens is judged at its stored length
    it('fails a reason that redaction lengthens past 500 characters (494 characters ending " ?key=1")', () => {
      const reason = `${'a'.repeat(487)} ?key=1`;
      expect(reason).toHaveLength(494);
      const answer = answerWith([verdict('x', 0, { reason }), verdict('x', 1), verdict('y', 0)]);
      expect(validateReviewAnswer(answer, jctx)).toMatchObject({ ok: true }); // control: fits as written
      expect(errorsOf(redactDeep(answer))).toEqual([expect.stringMatching(/^judgments\[0\]\.reason: /)]);
    });
  });
});
