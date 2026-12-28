import { duplicateFlowIds, PlannerOutputSchema } from '@smokejumper/ai';
import type { Spec } from '@smokejumper/spec';
import { specFingerprint } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import {
  MAX_SPEC_UPDATES,
  offeredSpecs,
  OfferedSpecSchema,
  specUpdatesJsonSchema,
  SpecUpdateSchema,
  validateSpecUpdates,
  type OfferedSpec,
} from '../src/commands/spec-refresh-answer';

// What a model may say about a spec it was offered for refresh: the limits are the planner's (one source), the keys are
// closed, and an answer's problems are all listed in one pass, in entry order.

const offered = (specId: string, over: Partial<OfferedSpec> = {}): OfferedSpec => ({
  specId,
  relFile: `specs/${specId}.md`,
  route: `/${specId}`,
  status: 'draft',
  fingerprint: 'f'.repeat(64),
  fields: { purpose: 'Home page.', flows: [], invariants: [] },
  ...over,
});
const flow = (id: string, steps: string[] = ['Click "Buy"']) => ({ id, steps });
const run = (raw: unknown, ...ids: string[]) => validateSpecUpdates(raw, ids.map((id) => offered(id)));
const errorsOf = (raw: unknown, ...ids: string[]): string[] => {
  const result = run(raw, ...ids);
  if (result.ok) throw new Error(`expected errors, got ${JSON.stringify(result.updates)}`);
  return result.errors;
};

describe('validateSpecUpdates: the error lines', () => {
  const TWO = ['home', 'cart'];
  it.each([
    ['not a list', { specId: 'home' }, TWO, 'specUpdates: must be a list'],
    ['a list that is a string', 'home', TWO, 'specUpdates: must be a list'],
    ['a list when the pack offers no spec', [{ specId: 'home', summary: 's' }], [], 'specUpdates: this pack offers no specs to refresh; leave the key out'],
    ['a spec the pack did not offer', [{ specId: 'a', summary: 's' }, { specId: 'b', summary: 's' }, { specId: 'x', summary: 's' }], ['a', 'b'], 'specUpdates[2].specId: "x" is not a spec this pack offers (it offers: a, b)'],
    ['a second update for one spec', [{ specId: 'a', summary: 's' }, { specId: 'b', summary: 's' }, { specId: 'c', summary: 's' }, { specId: 'a', summary: 't' }], ['a', 'b', 'c'], 'specUpdates[3]: a second update for spec "a"; leave one'],
    ['an update that names nothing to set', [{ specId: 'home' }], TWO, 'specUpdates[0]: an update needs at least one of purpose, summary, flows, invariants, criticality, tags'],
    ['a bad tag', [{ specId: 'home', summary: 's' }, { specId: 'cart', tags: ['ok', 'Bad Tag'] }], TWO, 'specUpdates[1].tags[1]: a tag is lowercase letters, digits and "-", 1 to 32 characters, starting with a letter or digit (/^[a-z0-9][a-z0-9-]{0,31}$/)'],
    ['a key an update may not set', [{ specId: 'home', status: 'approved', summary: 's' }], TWO, 'specUpdates[0].status: unknown key; an update may set purpose, summary, flows, invariants, criticality, tags'],
    ['a stamp the CLI owns', [{ specId: 'home', summary: 's', reviewed: { at: '2026-12-19' } }], TWO, 'specUpdates[0].reviewed: unknown key; an update may set purpose, summary, flows, invariants, criticality, tags'],
    ['a criticality that is not one', [{ specId: 'home', criticality: 'urgent' }], TWO, 'specUpdates[0].criticality: must be one of high, normal, low'],
    ['an entry that is not an object', [{ specId: 'home', summary: 's' }, null], TWO, 'specUpdates[1]: Invalid input: expected object, received null'],
  ])('%s gives the line %#', (_what, raw, ids, line) => {
    expect(errorsOf(raw, ...ids)).toEqual([line]);
  });

  it('a spec id with a newline is shown on one line, the newline escaped', () => {
    expect(errorsOf([{ specId: 'a\n::error::pwned', summary: 's' }], 'a')).toEqual(['specUpdates[0].specId: "a\\n::error::pwned" is not a spec this pack offers (it offers: a)']);
  });

  it('an unknown key the model wrote is one line of plain text of at most 303 characters', () => {
    const [line, ...rest] = errorsOf([{ specId: 'home', summary: 's', ['k'.repeat(5000) + '\n::error::x']: 1 }], 'home');
    expect(rest).toEqual([]);
    expect(line).toHaveLength(303);
    expect(line?.startsWith(`specUpdates[0].${'k'.repeat(50)}`)).toBe(true);
    expect(line?.endsWith('...')).toBe(true);
    expect(line).not.toMatch(/[\u0000-\u001f]/);
  });

  it('an unknown key with a newline in it is one line', () => {
    expect(errorsOf([{ specId: 'home', summary: 's', 'a\n::error::x': 1 }], 'home')).toEqual([
      'specUpdates[0].a ::error::x: unknown key; an update may set purpose, summary, flows, invariants, criticality, tags',
    ]);
  });

  it('a long tag listed twice is reported in one bounded line', () => {
    const tag = 'T'.repeat(5000);
    const lines = errorsOf([{ specId: 'home', tags: [tag, tag] }], 'home');
    expect(lines.length).toBeGreaterThan(0);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(303);
  });

  it('a list of 200 updates is accepted and 201 is refused', () => {
    const ids = Array.from({ length: MAX_SPEC_UPDATES + 1 }, (_, i) => `s${i}`);
    const updates = ids.map((specId) => ({ specId, summary: 's' }));
    expect(run(updates.slice(0, MAX_SPEC_UPDATES), ...ids)).toMatchObject({ ok: true });
    expect(errorsOf(updates, ...ids)).toEqual(['specUpdates: at most 200 updates']);
  });

  it('every problem of a list is reported in one pass, in entry order', () => {
    const raw = [{ specId: 'home' }, { specId: 'cart', tags: ['Bad'] }, { specId: 'nope', summary: 's' }];
    expect(errorsOf(raw, 'home', 'cart')).toEqual([
      'specUpdates[0]: an update needs at least one of purpose, summary, flows, invariants, criticality, tags',
      expect.stringMatching(/^specUpdates\[1\]\.tags\[0\]: /),
      'specUpdates[2].specId: "nope" is not a spec this pack offers (it offers: home, cart)',
    ]);
  });

  it('an answer without specUpdates is no update and no error', () => {
    expect(run(undefined, 'home')).toEqual({ ok: true, updates: [] });
  });

  it('an empty list is no update and no error, also when the pack offers nothing', () => {
    expect(run([])).toEqual({ ok: true, updates: [] });
  });
});

describe('validateSpecUpdates: the planner limits', () => {
  const planner = (over: Record<string, unknown>) => PlannerOutputSchema.safeParse({ purpose: 'p', ...over }).success;
  const update = (over: Record<string, unknown>) => run([{ specId: 'home', ...over }], 'home').ok;
  const steps13 = Array.from({ length: 13 }, (_, i) => `Step ${i}`);

  it.each([
    ['a 301-character purpose', { purpose: 'x'.repeat(301) }],
    ['6 flows', { flows: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => flow(id)) }],
    ['9 invariants', { invariants: Array.from({ length: 9 }, (_, i) => `Invariant ${i}`) }],
    ['a 13-step flow', { flows: [flow('a', steps13)] }],
    ['an empty purpose', { purpose: '' }],
    ['a flow id with capitals', { flows: [flow('Bad')] }],
  ])('%s is refused here and by PlannerOutputSchema alike', (_what, over) => {
    expect(planner(over)).toBe(false);
    expect(update(over)).toBe(false);
  });

  it.each([
    ['a 300-character purpose', { purpose: 'x'.repeat(300) }],
    ['5 flows', { flows: ['a', 'b', 'c', 'd', 'e'].map((id) => flow(id)) }],
    ['8 invariants', { invariants: Array.from({ length: 8 }, (_, i) => `Invariant ${i}`) }],
    ['a 12-step flow', { flows: [flow('a', steps13.slice(0, 12))] }],
  ])('%s is accepted here and by PlannerOutputSchema alike', (_what, over) => {
    expect(planner(over)).toBe(true);
    expect(update(over)).toBe(true);
  });

  it('two flows with one id are refused with the planner line', () => {
    const flows = [flow('a'), flow('a')];
    expect(errorsOf([{ specId: 'home', flows }], 'home')).toEqual(['specUpdates[0].flows[1].id: duplicate flow id "a"']);
    const planned = PlannerOutputSchema.safeParse({ purpose: 'p', flows });
    expect(planned.success ? [] : planned.error.issues.map((i) => i.message)).toEqual(['duplicate flow id "a"']);
  });

  it('duplicateFlowIds lists the second and later uses of an id, in order, and nothing for unique ids', () => {
    expect(duplicateFlowIds([{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'b' }, { id: 'a' }])).toEqual([
      { index: 2, id: 'a' },
      { index: 3, id: 'b' },
      { index: 4, id: 'a' },
    ]);
    expect(duplicateFlowIds([{ id: 'a' }, { id: 'b' }])).toEqual([]);
    expect(duplicateFlowIds([])).toEqual([]);
  });

  it('a flow with expect: null parses to a flow with no expect key, as the planner does', () => {
    const result = run([{ specId: 'home', flows: [{ id: 'a', steps: ['Click "Buy"'], expect: null }] }], 'home');
    expect(result).toEqual({ ok: true, updates: [{ specId: 'home', flows: [{ id: 'a', steps: ['Click "Buy"'] }] }] });
    expect(result.ok && Object.keys(result.updates[0]?.flows?.[0] ?? {})).toEqual(['id', 'steps']);
  });

  it.each([
    ['summary', 1000, 1001, (n: number) => ({ summary: 'x'.repeat(n) })],
    ['tags', 10, 11, (n: number) => ({ tags: Array.from({ length: n }, (_, i) => `t${i}`) })],
    ['a tag', 32, 33, (n: number) => ({ tags: ['t'.repeat(n)] })],
  ])('%s accepts %i and refuses %i', (_what, ok, over, make) => {
    expect(update(make(ok))).toBe(true);
    expect(update(make(over))).toBe(false);
  });

  it('a tag listed twice is refused, as the spec parser refuses it', () => {
    expect(errorsOf([{ specId: 'home', tags: ['a', 'b', 'a'] }], 'home')).toEqual(['specUpdates[0].tags[2]: tag "a" is listed twice']);
  });

  it('an empty summary is refused', () => {
    expect(update({ summary: '' })).toBe(false);
  });
});

describe('validateSpecUpdates: what an update says', () => {
  it('an update that names only summary has no flows and no invariants key', () => {
    const result = run([{ specId: 'home', summary: 'Shows the product grid.' }], 'home');
    expect(result).toEqual({ ok: true, updates: [{ specId: 'home', summary: 'Shows the product grid.' }] });
  });

  it('an update may set invariants to none on purpose', () => {
    expect(run([{ specId: 'home', invariants: [] }], 'home')).toEqual({ ok: true, updates: [{ specId: 'home', invariants: [] }] });
  });

  it('an update may set flows to none on purpose', () => {
    expect(run([{ specId: 'home', flows: [] }], 'home')).toEqual({ ok: true, updates: [{ specId: 'home', flows: [] }] });
  });

  it('an update that sets every field gives them all back', () => {
    const update = { specId: 'home', purpose: 'Shop home.', summary: 'Grid.', flows: [flow('buy')], invariants: ['Prices in dollars'], criticality: 'high', tags: ['shop'] };
    expect(run([update], 'home')).toEqual({ ok: true, updates: [update] });
  });

  it('SpecUpdateSchema is closed: an extra key is refused', () => {
    expect(SpecUpdateSchema.safeParse({ specId: 'home', summary: 's', route: '/x' }).success).toBe(false);
  });

  it('the JSON Schema of the updates lists the six fields and no other key, with no default for any of them', () => {
    const schema = specUpdatesJsonSchema() as { type: string; maxItems: number; items: { additionalProperties: unknown; required: string[]; properties: Record<string, { default?: unknown }> } };
    expect(schema.type).toBe('array');
    expect(schema.maxItems).toBe(200);
    expect(schema.items.additionalProperties).toBe(false);
    expect(schema.items.required).toEqual(['specId']);
    expect(Object.keys(schema.items.properties)).toEqual(['specId', 'purpose', 'summary', 'flows', 'invariants', 'criticality', 'tags']);
    expect(Object.values(schema.items.properties).filter((p) => 'default' in p)).toEqual([]);
  });
});

const spec = (id: string, over: Record<string, unknown> = {}, body = ''): Spec => ({
  id,
  file: `/p/specs/${id}.md`,
  relFile: `specs/${id}.md`,
  frontmatter: { route: `/${id}`, purpose: 'Home page.', sources: [], flows: [], invariants: [], checks: {}, status: 'draft', ...over } as Spec['frontmatter'],
  body,
  lines: {},
});

describe('offeredSpecs and OfferedSpecSchema', () => {
  const home = spec('home', { summary: 'Grid.', criticality: 'high', tags: ['shop'], flows: [flow('buy')], invariants: ['Prices in dollars'] });
  const cart = spec('cart', { status: 'approved' });
  const about = spec('about');

  it('offeredSpecs lists the specs of the given routes by id, with their fingerprint and current fields', () => {
    const list = offeredSpecs([home, cart, about], new Set(['/home', '/cart']));
    expect(list).toEqual([
      { specId: 'cart', relFile: 'specs/cart.md', route: '/cart', status: 'approved', fingerprint: specFingerprint(cart), fields: { purpose: 'Home page.', flows: [], invariants: [] } },
      {
        specId: 'home',
        relFile: 'specs/home.md',
        route: '/home',
        status: 'draft',
        fingerprint: specFingerprint(home),
        fields: { purpose: 'Home page.', summary: 'Grid.', flows: [flow('buy')], invariants: ['Prices in dollars'], criticality: 'high', tags: ['shop'] },
      },
    ]);
  });

  describe('a secret in the spec text', () => {
    // built from parts at run time (D283): no committed file holds a secret-shaped string
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const leaky = spec('leaky', {
      purpose: `Sign in with ${awsKey}`,
      summary: `Uses ${awsKey}`,
      flows: [{ id: 'login', steps: [`Fill the key field with ${awsKey}`], expect: `Key ${awsKey} accepted` }],
      invariants: [`Never print ${awsKey}`],
    });

    it('is masked in every refreshable text field of the offer, and the fingerprint still comes from the real spec', () => {
      const [item] = offeredSpecs([leaky], new Set(['/leaky']));

      expect(JSON.stringify(item)).not.toContain(awsKey);
      expect(item?.fields).toEqual({
        purpose: 'Sign in with AKIA…REDACTED',
        summary: 'Uses AKIA…REDACTED',
        flows: [{ id: 'login', steps: ['Fill the key field with AKIA…REDACTED'], expect: 'Key AKIA…REDACTED accepted' }],
        invariants: ['Never print AKIA…REDACTED'],
      });
      expect(item?.fingerprint).toBe(specFingerprint(leaky));
    });

    it('leaves a spec with no secret as it is (control)', () => {
      const [item] = offeredSpecs([home], new Set(['/home']));

      expect(item?.fields).toEqual({ purpose: 'Home page.', summary: 'Grid.', flows: [flow('buy')], invariants: ['Prices in dollars'], criticality: 'high', tags: ['shop'] });
    });

    it('does not change the spec it reads', () => {
      offeredSpecs([leaky], new Set(['/leaky']));

      expect(leaky.frontmatter.purpose).toBe(`Sign in with ${awsKey}`);
    });
  });

  it('offeredSpecs offers nothing for a route no spec has', () => {
    expect(offeredSpecs([home], new Set(['/other']))).toEqual([]);
  });

  it('offeredSpecs does not mutate or alias the spec it reads', () => {
    const [item] = offeredSpecs([home], new Set(['/home']));
    item?.fields.flows.push(flow('injected'));
    expect(home.frontmatter.flows).toEqual([flow('buy')]);
  });

  it('OfferedSpecSchema reads back what offeredSpecs wrote', () => {
    const list = offeredSpecs([home, cart], new Set(['/home', '/cart']));
    expect(list.map((item) => OfferedSpecSchema.parse(JSON.parse(JSON.stringify(item))))).toEqual(list);
  });

  it.each([
    ['an extra key', (o: Record<string, unknown>) => ({ ...o, extra: 1 })],
    ['a status that is neither', (o: Record<string, unknown>) => ({ ...o, status: 'done' })],
    ['an extra key in fields', (o: Record<string, unknown>) => ({ ...o, fields: { ...(o.fields as object), reviewed: {} } })],
    ['no fingerprint', ({ fingerprint: _f, ...rest }: Record<string, unknown>) => rest],
  ])('OfferedSpecSchema refuses %s in a pack.json read back', (_what, mutate) => {
    expect(OfferedSpecSchema.safeParse(mutate(offered('home') as unknown as Record<string, unknown>)).success).toBe(false);
  });
});
