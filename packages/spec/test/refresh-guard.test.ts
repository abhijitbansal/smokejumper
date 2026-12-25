import { fc, it as propIt } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { checkRefreshedCompact, checkRefreshedMarkdown } from '../src/refresh';
import { refreshSpecMarkdown, refreshSpecsYaml, SpecRefreshError, type SpecFrontmatter, type SpecRefreshPatch } from '../src/index';
import { entry, md, MD, MD_FILE, TWO, yaml, YAML_FILE } from './refresh-helpers';

const word = fc.stringMatching(/^[a-z0-9]{1,8}$/);
const text = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 24 });
const flowArb = fc.record({ id: word, steps: fc.array(text, { minLength: 1, maxLength: 3 }), expect: text }, { requiredKeys: ['id', 'steps'] });
const day = fc.date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2099-12-31T00:00:00Z'), noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10));
const patchArb: fc.Arbitrary<SpecRefreshPatch> = fc.record(
  {
    purpose: text,
    summary: text,
    flows: fc.uniqueArray(flowArb, { selector: (f) => f.id, maxLength: 3 }),
    invariants: fc.array(text, { maxLength: 3 }),
    criticality: fc.constantFrom('high' as const, 'normal' as const, 'low' as const),
    tags: fc.uniqueArray(word, { maxLength: 4 }),
    reviewed: fc.record({ at: day, model: text, harness: text }, { requiredKeys: ['at'] }),
  },
  { requiredKeys: [] },
);
const YAML_START = yaml(`
# shop
home:
  route: /
  purpose: Home # landing
  tags: [a, b] # labels
  flows:
    - id: login # keep
      steps:
        - open
  invariants:
    # rules
    - one # first
    - two
  status: draft # st
  notes: Check it.
cart:
  route: /cart
  purpose: Cart
`);
const MD_START = ['---', 'route: /', 'purpose: Home # landing', 'tags: [a, b] # labels', 'invariants:', '  # rules', '  - one # first', '  - two', 'status: draft # st', '---', '', 'Body.', ''].join('\n');

/** The frontmatter the patch should give: the old one with the patch's keys replaced (an empty list for `tags` is no key). */
function expected(old: SpecFrontmatter, patch: SpecRefreshPatch): unknown {
  const next: Record<string, unknown> = { ...old };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'tags' && Array.isArray(value) && value.length === 0) delete next.tags;
    else next[key] = value;
  }
  return JSON.parse(JSON.stringify(next));
}
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

// The guard is the safety net behind the transforms. These tests hand it texts a broken transform could write, so each
// refusal is reached on its own: the transform is correct in the suite above, and a guard that did nothing would pass it.
describe('the refresh guard on a compact file', () => {
  const GOOD = refreshSpecsYaml(TWO, 'home', { purpose: 'Home page' }, YAML_FILE);
  const guard = (next: string, changes: Record<string, unknown>) => () => checkRefreshedCompact(TWO, next, 'home', changes, YAML_FILE);

  it('accepts what the transform wrote', () => {
    expect(GOOD).toContain('purpose: Home page');
    expect(guard(GOOD, { purpose: 'Home page' })).not.toThrow();
  });

  it('refuses a result that lost a comment of the old text, and names the comment', () => {
    const lost = GOOD.replace(' # the landing page', '');
    expect(guard(lost, { purpose: 'Home page' })).toThrow(SpecRefreshError);
    expect(guard(lost, { purpose: 'Home page' })).toThrow('refresh would lose the comment "the landing page" of home; nothing was written');
  });

  it('refuses a result that lost a comment line above an entry', () => {
    const lost = GOOD.replace('# shop specs\n', '');
    expect(guard(lost, { purpose: 'Home page' })).toThrow(/refresh would lose the comment "shop specs" of home/);
  });

  it('refuses a result that changed a key outside the patch of the target entry', () => {
    const changed = GOOD.replace('status: draft', 'status: approved');
    expect(guard(changed, { purpose: 'Home page' })).toThrow('refresh would change status of home; nothing was written');
  });

  it('refuses a result that changed another entry', () => {
    const changed = GOOD.replace('purpose: Cart', 'purpose: Basket');
    expect(guard(changed, { purpose: 'Home page' })).toThrow('refresh would change purpose of cart; nothing was written');
  });

  it('refuses a result that does not hold the patch', () => {
    expect(guard(TWO, { purpose: 'Home page' })).toThrow('refresh would change purpose of home; nothing was written');
  });
});

describe('the refresh guard on a .md spec', () => {
  const GOOD = refreshSpecMarkdown(MD, { summary: 'S' }, MD_FILE);
  const guard = (next: string, changes: Record<string, unknown>) => () => checkRefreshedMarkdown(MD, next, 'home', changes, MD_FILE);

  it('accepts what the transform wrote', () => {
    expect(GOOD).toContain('summary: S');
    expect(guard(GOOD, { summary: 'S' })).not.toThrow();
  });

  it('refuses a result that lost a comment of the old frontmatter, and names the comment', () => {
    const lost = GOOD.replace(' # keep me', '');
    expect(guard(lost, { summary: 'S' })).toThrow(SpecRefreshError);
    expect(guard(lost, { summary: 'S' })).toThrow('refresh would lose the comment "keep me" of home; nothing was written');
  });

  it('refuses a result that changed a key outside the patch', () => {
    const changed = GOOD.replace('status: draft', 'status: approved');
    expect(guard(changed, { summary: 'S' })).toThrow('refresh would change status of home; nothing was written');
  });

  it('refuses a result that changed the body', () => {
    const changed = GOOD.replace('Some text.', 'Other text.');
    expect(guard(changed, { summary: 'S' })).toThrow('refresh would change the body of home; nothing was written');
  });
});

describe('refresh properties', () => {
  propIt.prop([patchArb])('a compact entry gives the old spec with exactly the patch keys replaced, and the other entry and the notes stay', (patch) => {
    const next = refreshSpecsYaml(YAML_START, 'home', patch, YAML_FILE);
    const before = entry(YAML_START, 'home');
    const after = entry(next, 'home');
    expect(json(after.frontmatter)).toEqual(expected(before.frontmatter, patch));
    expect(after.body).toBe('Check it.');
    expect(json(entry(next, 'cart').frontmatter)).toEqual(json(entry(YAML_START, 'cart').frontmatter));
    expect(refreshSpecsYaml(next, 'home', patch, YAML_FILE)).toBe(next);
  });

  propIt.prop([patchArb])('a .md spec gives the old spec with exactly the patch keys replaced, and the body stays', (patch) => {
    const next = refreshSpecMarkdown(MD_START, patch, MD_FILE);
    expect(json(md(next).frontmatter)).toEqual(expected(md(MD_START).frontmatter, patch));
    expect(next.endsWith('\n---\n\nBody.\n')).toBe(true);
    expect(refreshSpecMarkdown(next, patch, MD_FILE)).toBe(next);
  });
});
