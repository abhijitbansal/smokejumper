import { describe, expect, it } from 'vitest';
import { ReportSchema } from '../src/report-schema';
import { reviewAnswerJsonSchema, reviewAnswerSchema, validateReviewAnswer } from '../src/review-schema';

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
const HANDLED = new Set(['$schema', 'type', 'properties', 'required', 'additionalProperties', 'enum', 'minLength', 'maxLength', 'maxItems', 'items', 'minimum', 'maximum']);
function jsonSchemaAccepts(schema: any, value: unknown): boolean {
  for (const key of Object.keys(schema)) if (!HANDLED.has(key)) throw new Error(`the test validator does not know the keyword "${key}"`);
  if (schema.enum !== undefined && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') return false;
      return value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
    case 'array':
      if (!Array.isArray(value) || value.length > (schema.maxItems ?? Infinity)) return false;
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

const withFinding = (over: Record<string, unknown>) => ({ ...valid, findings: [{ ...finding, ...over }] });
const without = (key: string) => {
  const { [key]: _gone, ...rest } = finding as Record<string, unknown>;
  return { ...valid, findings: [rest] };
};

const CASES: Array<[string, unknown, boolean]> = [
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
  ['a finding without evidence', without('evidence'), false],
  ['an answer without reviewer', { findings: [] }, false],
  ['an answer without findings', { reviewer: {} }, false],
  ['a text instead of an answer', 'looks fine', false],
  ['null', null, false],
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
    expect(text.match(/"additionalProperties":false/g)).toHaveLength(3);
    expect(text).toContain('"enum":["wording","visual","layout","ux","content","consistency","accessibility","other"]');
  });
});

describe('the review stored in a report', () => {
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

  it('stays strict for an answer that is being ingested', () => {
    expect(reviewAnswerSchema.safeParse({ reviewer: {}, findings: stored.findings }).success).toBe(false);
  });
});

describe('validateReviewAnswer', () => {
  const ctx = { routes: ['/pricing', '/about'], widths: [375, 1440] };

  it('accepts a valid answer and returns it unchanged', () => {
    expect(validateReviewAnswer(valid, ctx)).toEqual({ ok: true, answer: valid });
  });

  it('accepts a finding with no viewport', () => {
    expect(validateReviewAnswer({ reviewer: {}, findings: [minimalFinding] }, ctx)).toEqual({ ok: true, answer: { reviewer: {}, findings: [minimalFinding] } });
  });

  it('names the JSON path of an unknown key', () => {
    expect(validateReviewAnswer(withFinding({ extra: 1 }), ctx)).toEqual({ ok: false, errors: ['findings[0].extra: unknown key'] });
  });

  it('names the JSON path of an unknown top-level key', () => {
    expect(validateReviewAnswer({ ...valid, verdict: 'ok' }, ctx)).toEqual({ ok: false, errors: ['verdict: unknown key'] });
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
    const r = validateReviewAnswer(withFinding({ route: '/nowhere' }), { routes, widths: [375] });
    expect((r as { errors: string[] }).errors[0]).toBe(`routes of this run: ${routes.slice(0, 20).join(', ')}, and 1 more`);
  });

  it('lists exactly 20 routes with no "more" when the run has 20', () => {
    const routes = Array.from({ length: 20 }, (_, i) => `/r${String(i).padStart(2, '0')}`);
    const r = validateReviewAnswer(withFinding({ route: '/nowhere' }), { routes, widths: [375] });
    expect((r as { errors: string[] }).errors[0]).toBe(`routes of this run: ${routes.join(', ')}`);
  });

  it('says there are no routes when the run has none', () => {
    const r = validateReviewAnswer(withFinding({ route: '/nowhere' }), { routes: [], widths: [375] });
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
});
