import { describe, expect, it } from 'vitest';
import { planAnswerJsonSchema, PlanAnswerSchema, type PlanPack } from '../src/commands/plan-answer';
import { renderPlanPackMarkdown } from '../src/commands/plan-pack';

// The answer an agent writes for `plan --ingest` (D237): the zod schema the ingest checks it with and the JSON Schema
// of `drafts.schema.json` must give the same verdict for every sample, at both sides of every limit (D233).

const flow = { id: 'pick-plan', steps: ['Click "Pro"'], expect: 'shows "Pro selected"' };
const draft = { route: '/pricing', purpose: 'Choose a plan.', flows: [flow], invariants: ['Prices are shown in dollars'] };
const valid = { drafter: { model: 'claude-haiku-5-5', harness: 'claude-code' }, drafts: [draft] };

const withDraft = (over: Record<string, unknown>) => ({ ...valid, drafts: [{ ...draft, ...over }] });
const withFlow = (over: Record<string, unknown>) => withDraft({ flows: [{ ...flow, ...over }] });
const withoutDraftKey = (key: string) => {
  const { [key]: _gone, ...rest } = draft as Record<string, unknown>;
  return { ...valid, drafts: [rest] };
};
const withoutFlowKey = (key: string) => {
  const { [key]: _gone, ...rest } = flow as Record<string, unknown>;
  return withDraft({ flows: [rest] });
};

/**
 * A validator for the few JSON Schema keywords the answer schema uses, written here so the check does not depend on how
 * the schema was made. A keyword it does not know fails loudly instead of passing silently.
 */
const HANDLED = new Set(['$schema', 'type', 'properties', 'required', 'additionalProperties', 'enum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'items', 'pattern', 'anyOf', 'default']);
function jsonSchemaAccepts(schema: any, value: unknown): boolean {
  for (const key of Object.keys(schema)) if (!HANDLED.has(key)) throw new Error(`the test validator does not know the keyword "${key}"`);
  if (schema.anyOf !== undefined && !schema.anyOf.some((s: unknown) => jsonSchemaAccepts(s, value))) return false;
  if (schema.enum !== undefined && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case undefined:
      return true;
    case 'null':
      return value === null;
    case 'string':
      if (typeof value !== 'string') return false;
      if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) return false;
      return value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity);
    case 'array':
      if (!Array.isArray(value) || value.length > (schema.maxItems ?? Infinity) || value.length < (schema.minItems ?? 0)) return false;
      return value.every((item) => jsonSchemaAccepts(schema.items, item));
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
      const record = value as Record<string, unknown>;
      const props: Record<string, unknown> = schema.properties ?? {};
      if ((schema.required ?? []).some((key: string) => !(key in record))) return false;
      return Object.entries(record).every(([key, item]) => (key in props ? jsonSchemaAccepts(props[key], item) : schema.additionalProperties !== false));
    }
    default:
      throw new Error(`the test validator does not know the type "${String(schema.type)}"`);
  }
}

const CASES: Array<[string, unknown, boolean]> = [
  ['a full answer', valid, true],
  ['an answer with no drafts', { drafter: {}, drafts: [] }, true],
  ['a draft with only a route and a purpose', { drafter: {}, drafts: [{ route: '/a', purpose: 'p' }] }, true],
  ['a flow without expect', withoutFlowKey('expect'), true],
  ['a flow whose expect is null', withFlow({ expect: null }), true],
  ['an unknown top-level key', { ...valid, extra: 1 }, false],
  ['an unknown key in a draft', withDraft({ extra: 1 }), false],
  // the planner's own flow schema is open: the model path drops such a key too, and the answer reuses it unchanged (D237)
  ['an unknown key in a flow (dropped, as on the model path)', withFlow({ extra: 1 }), true],
  ['an unknown key in drafter', { ...valid, drafter: { model: 'm', vendor: 'x' } }, false],
  ['a drafter model of 200 characters', { ...valid, drafter: { model: 'm'.repeat(200) } }, true],
  ['a drafter model of 201 characters', { ...valid, drafter: { model: 'm'.repeat(201) } }, false],
  ['a drafter harness of 100 characters', { ...valid, drafter: { harness: 'h'.repeat(100) } }, true],
  ['a drafter harness of 101 characters', { ...valid, drafter: { harness: 'h'.repeat(101) } }, false],
  ['an answer without drafter', { drafts: [] }, false],
  ['an answer without drafts', { drafter: {} }, false],
  ['drafts given as an object', { ...valid, drafts: draft }, false],
  ['an empty route', withDraft({ route: '' }), false],
  ['a route of 500 characters', withDraft({ route: `/${'r'.repeat(499)}` }), true],
  ['a route of 501 characters', withDraft({ route: `/${'r'.repeat(500)}` }), false],
  ['a draft without route', withoutDraftKey('route'), false],
  ['a draft without purpose', withoutDraftKey('purpose'), false],
  ['a purpose of 300 characters', withDraft({ purpose: 'p'.repeat(300) }), true],
  ['a purpose of 301 characters', withDraft({ purpose: 'p'.repeat(301) }), false],
  ['an empty purpose', withDraft({ purpose: '' }), false],
  ['5 flows', withDraft({ flows: Array.from({ length: 5 }, (_v, i) => ({ ...flow, id: `flow-${i}` })) }), true],
  ['6 flows', withDraft({ flows: Array.from({ length: 6 }, (_v, i) => ({ ...flow, id: `flow-${i}` })) }), false],
  ['a flow id with a capital letter', withFlow({ id: 'Pick-plan' }), false],
  ['a flow id that starts with a hyphen', withFlow({ id: '-pick' }), false],
  ['a flow id of digits and hyphens', withFlow({ id: '3-step-flow' }), true],
  ['a flow without id', withoutFlowKey('id'), false],
  ['a flow without steps', withoutFlowKey('steps'), false],
  ['a flow with no step', withFlow({ steps: [] }), false],
  ['12 steps', withFlow({ steps: Array.from({ length: 12 }, () => 'Click "Pro"') }), true],
  ['13 steps', withFlow({ steps: Array.from({ length: 13 }, () => 'Click "Pro"') }), false],
  ['a step of 300 characters', withFlow({ steps: ['s'.repeat(300)] }), true],
  ['a step of 301 characters', withFlow({ steps: ['s'.repeat(301)] }), false],
  ['an empty step', withFlow({ steps: [''] }), false],
  ['an expect of 300 characters', withFlow({ expect: 'e'.repeat(300) }), true],
  ['an expect of 301 characters', withFlow({ expect: 'e'.repeat(301) }), false],
  ['an empty expect', withFlow({ expect: '' }), false],
  ['8 invariants', withDraft({ invariants: Array.from({ length: 8 }, () => 'i') }), true],
  ['9 invariants', withDraft({ invariants: Array.from({ length: 9 }, () => 'i') }), false],
  ['an invariant of 300 characters', withDraft({ invariants: ['i'.repeat(300)] }), true],
  ['an invariant of 301 characters', withDraft({ invariants: ['i'.repeat(301)] }), false],
  ['an empty invariant', withDraft({ invariants: [''] }), false],
  // the three optional keys of a first draft (D351); the limits are those of an update (D330)
  ['a draft with a summary of 1000 characters', withDraft({ summary: 's'.repeat(1000) }), true],
  ['a draft with a summary of 1001 characters', withDraft({ summary: 's'.repeat(1001) }), false],
  ['a draft with an empty summary', withDraft({ summary: '' }), false],
  ['a draft with criticality high', withDraft({ criticality: 'high' }), true],
  ['a draft with criticality normal', withDraft({ criticality: 'normal' }), true],
  ['a draft with criticality low', withDraft({ criticality: 'low' }), true],
  ['a draft with criticality urgent', withDraft({ criticality: 'urgent' }), false],
  ['a draft with 10 tags', withDraft({ tags: Array.from({ length: 10 }, (_v, i) => `tag-${i}`) }), true],
  ['a draft with 11 tags', withDraft({ tags: Array.from({ length: 11 }, (_v, i) => `tag-${i}`) }), false],
  ['a draft with no tags in its list', withDraft({ tags: [] }), true],
  ['a tag of 32 characters', withDraft({ tags: ['t'.repeat(32)] }), true],
  ['a tag of 33 characters', withDraft({ tags: ['t'.repeat(33)] }), false],
  ['a tag with a capital letter', withDraft({ tags: ['Checkout'] }), false],
  ['a tag that starts with a hyphen', withDraft({ tags: ['-pay'] }), false],
  ['a tag of digits and hyphens', withDraft({ tags: ['3-d-secure'] }), true],
  ['tags given as a text', withDraft({ tags: 'checkout' }), false],
  ['a text instead of an answer', 'looks fine', false],
  ['null', null, false],
];

describe('PlanAnswerSchema', () => {
  it.each(CASES)('gives the expected verdict for %s', (_name, sample, expected) => {
    expect(PlanAnswerSchema.safeParse(sample).success).toBe(expected);
  });

  it('rejects two flows with one id, which the JSON Schema cannot say (the ingest says it too)', () => {
    const answer = withDraft({ flows: [flow, flow] });
    const parsed = PlanAnswerSchema.safeParse(answer);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.message)).toEqual(['duplicate flow id "pick-plan"']);
  });

  it.each([
    ['summary', 'x'.repeat(1001), 'drafts[0].summary', 'at most 1000 characters'],
    ['criticality', 'urgent', 'drafts[0].criticality', 'must be one of high, normal, low'],
    ['tags', ['Checkout'], 'drafts[0].tags[0]', 'a tag is lowercase letters, digits and "-"'],
    ['tags', ['a', 'a'], 'drafts[0].tags[1]', 'tag "a" is listed twice'],
  ])('refuses a draft with a bad %s, with its path and the rule', (key, value, path, message) => {
    const parsed = PlanAnswerSchema.safeParse(withDraft({ [key]: value }));
    expect(parsed.success).toBe(false);
    const issue = parsed.error?.issues[0];
    const shown = (issue?.path ?? []).reduce<string>((out, part) => (typeof part === 'number' ? `${out}[${part}]` : out === '' ? String(part) : `${out}.${String(part)}`), '');
    expect([parsed.error?.issues.length, shown]).toEqual([1, path]);
    expect(issue?.message).toContain(message);
  });

  it('accepts a draft without the three keys, as before (control)', () => {
    const parsed = PlanAnswerSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
    expect(Object.keys(parsed.data?.drafts[0] ?? {}).sort()).toEqual(['flows', 'invariants', 'purpose', 'route']);
  });

  it('keeps the three keys of a draft that gives them', () => {
    const parsed = PlanAnswerSchema.safeParse(withDraft({ summary: 'Shows plans.', criticality: 'high', tags: ['billing'] }));
    expect(parsed.data?.drafts[0]).toMatchObject({ summary: 'Shows plans.', criticality: 'high', tags: ['billing'] });
  });
});

describe('pack.md (D351)', () => {
  const pack: PlanPack = {
    schemaVersion: 1,
    runDir: '/run',
    configPath: '/p/smokejumper.config.yaml',
    specsDir: '/p/smokejumper/specs',
    baseURL: 'http://localhost:3100',
    routes: [{ route: '/pricing', url: 'http://localhost:3100/pricing', title: 'Pricing', links: [], snapshot: 'plan/1.yml' }],
    answerPath: '/run/plan/answer.json',
    ingestCommand: "smokejumper plan --ingest '/run/plan/answer.json'",
  };
  const text = renderPlanPackMarkdown(pack);

  it('says what summary, criticality and tags are for, their limits, and that each may be left out', () => {
    const lines = text.split('\n');
    const rule = (key: string) => lines.find((line) => line.startsWith(`- \`${key}\` (optional)`)) ?? '';
    expect(rule('summary')).toContain('1 to 1000 characters');
    expect(rule('criticality')).toContain('`high`, `normal` or `low`');
    expect(rule('tags')).toContain('at most 10');
    for (const key of ['summary', 'criticality', 'tags']) expect(rule(key)).toMatch(/[Ll]eave it out/);
  });

  it('says that the code of a hidden character does not belong in a step, because the page does not show it', () => {
    const line = text.split('\n').find((l) => l.includes('\\u{200B}')) ?? '';
    expect(line).toMatch(/hidden character/);
    expect(line).toMatch(/never put one into a step or an `expect`/i);
  });

  it('says how the address of an expectation is compared, in one rule line (D459)', () => {
    const lines = text.split('\n').filter((line) => line.startsWith('- A `URL contains` path'));
    expect(lines).toEqual([
      '- A `URL contains` path is compared by whole segments with the path and query of the address: `/x` also matches `/x/42`, `/x.html` and `/x/index.html` but not `/x-error`, and a `#` part of the address counts only when the path you write has one (`/docs#install`).',
    ]);
  });

  it('shows an example answer that the ingest accepts, with the three keys in it', () => {
    const example = /```json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '';
    const parsed = PlanAnswerSchema.safeParse(JSON.parse(example));
    expect(parsed.success).toBe(true);
    expect(parsed.data?.drafts[0]).toMatchObject({ criticality: 'high', tags: ['billing'] });
    expect(typeof parsed.data?.drafts[0]?.summary).toBe('string');
  });
});

describe('planAnswerJsonSchema', () => {
  const jsonSchema = planAnswerJsonSchema();

  it.each(CASES)('gives the same verdict as the zod schema for %s', (_name, sample, expected) => {
    expect(jsonSchemaAccepts(jsonSchema, sample)).toBe(expected);
  });

  it('is plain JSON that survives a round trip', () => {
    expect(JSON.parse(JSON.stringify(jsonSchema))).toEqual(jsonSchema);
  });
});
