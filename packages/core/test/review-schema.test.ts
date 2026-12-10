import { describe, expect, it } from 'vitest';
import { reviewAnswerJsonSchema, reviewAnswerSchema } from '../src/review-schema';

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
