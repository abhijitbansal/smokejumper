import type { Spec } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { selectByTags } from '../src/commands/spec-tags';

// `--tag` (D334): the specs that carry a tag; several tags are a union; a tag no spec carries is an error, so a typo is not an empty run.

function spec(id: string, tags?: string[]): Spec {
  return {
    id,
    file: `/p/specs/${id}.md`,
    relFile: `specs/${id}.md`,
    frontmatter: { route: `/${id}`, purpose: 'A page.', sources: [], flows: [], invariants: [], checks: {}, status: 'approved', ...(tags === undefined ? {} : { tags }) } as Spec['frontmatter'],
    body: '',
    lines: {},
  };
}

// a{checkout,payments} b{checkout} c{} d{admin}
const SPECS = [spec('a', ['checkout', 'payments']), spec('b', ['checkout']), spec('c'), spec('d', ['admin'])];
const idsOf = (result: ReturnType<typeof selectByTags>): string[] | string => ('specs' in result ? result.specs.map((s) => s.id) : result.error);

describe('selectByTags', () => {
  it.each([
    [[], ['a', 'b', 'c', 'd']],
    [['checkout'], ['a', 'b']],
    [['checkout', 'admin'], ['a', 'b', 'd']],
    [['payments', 'checkout'], ['a', 'b']],
    [['checkout', 'checkout'], ['a', 'b']],
  ] as const)('selectByTags %j selects %j', (tags, expected) => {
    expect(idsOf(selectByTags(SPECS, tags))).toEqual(expected);
  });

  it.each([
    [['nope'], '--tag "nope" matches no spec. Tags in use: admin, checkout, payments'],
    [['Checkout'], '--tag "Checkout": a tag is lowercase letters, digits and "-", at most 32 characters'],
    [['checkout', 'nope'], '--tag "nope" matches no spec. Tags in use: admin, checkout, payments'],
    [['-x'], '--tag "-x": a tag is lowercase letters, digits and "-", at most 32 characters'],
    [[''], '--tag "": a tag is lowercase letters, digits and "-", at most 32 characters'],
    [['a'.repeat(33)], `--tag "${'a'.repeat(33)}": a tag is lowercase letters, digits and "-", at most 32 characters`],
  ] as const)('selectByTags %j is the error %s', (tags, error) => {
    expect(selectByTags(SPECS, tags)).toEqual({ error });
  });

  it('accepts a tag of exactly 32 characters (control for the length error)', () => {
    const long = 'a'.repeat(32);
    expect(idsOf(selectByTags([spec('x', [long])], [long]))).toEqual(['x']);
  });

  it('with no tagged spec the error says so', () => {
    expect(selectByTags([spec('a'), spec('b')], ['checkout'])).toEqual({ error: '--tag "checkout" matches no spec. Tags in use: (no spec has tags)' });
  });

  it('with no tag it selects every spec, tagged or not, in the order given', () => {
    expect(idsOf(selectByTags([spec('z'), spec('a', ['x'])], []))).toEqual(['z', 'a']);
  });

  it('reports a bad value before a tag that matches no spec', () => {
    expect(selectByTags(SPECS, ['nope', 'Bad'])).toEqual({ error: '--tag "Bad": a tag is lowercase letters, digits and "-", at most 32 characters' });
  });

  it('prints a value with a line break on one line', () => {
    const result = selectByTags(SPECS, ['a\nb']);
    expect(result).toEqual({ error: '--tag "a b": a tag is lowercase letters, digits and "-", at most 32 characters' });
  });
});
