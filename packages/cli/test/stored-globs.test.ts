import { fc, it } from '@fast-check/vitest';
import { matchesExcludeGlobs } from '@smokejumper/spec';
import { describe, expect } from 'vitest';
import { isStoredGlob, storedGlobsMatcher } from '../src/compare/stored-globs';

/** The globs of a stored report (D412), matched with no regular expression: a report is input. */
const match = (glob: string, path: string): boolean | undefined => storedGlobsMatcher([glob])(path);

describe('isStoredGlob', () => {
  it.each(['/admin/**', '**/logout*', '/a?c', '/products/[id]', '/[...slug]', '/@me/+x', '/**', '**'])('takes %s', (glob) => {
    expect(isStoredGlob(glob)).toBe(true);
  });

  it.each([
    ['parentheses', '/(a|b)'],
    ['an extglob', '/+(a)'],
    ['braces', '/{a,b}'],
    ['a backslash', '/a\\*'],
    ['a class that is no name', '/[!a]'],
    ['a range', '/[a-z]'],
    ['a bracket left open', '/[id'],
    ['a negation', '!/a'],
    ['three stars', '/***b'],
    ['two stars inside a segment', '/a**'],
    ['a plus after a class', '/[id]+'],
    ['a leading dot segment', './a'],
    ['201 characters', `/${'a'.repeat(200)}`],
  ])('refuses %s', (_name, glob) => {
    expect(isStoredGlob(glob)).toBe(false);
  });
});

describe('storedGlobsMatcher', () => {
  it.each([
    ['/admin/**', '/admin', true],
    ['/admin/**', '/admin/users/1', true],
    ['/admin/**', '/administrator', false],
    ['/admin', '/admin/', true],
    ['/admin', '/Admin', true],
    ['/admin', '/admin/x', false],
    ['/admin/*', '/admin/x', true],
    ['/admin/*', '/admin/x/y', false],
    ['**/logout*', '/logout', true],
    ['**/logout*', '/a/b/logout-now', true],
    ['**/logout*', '/a/logout/now', false],
    ['/a/**/z', '/a/z', true],
    ['/a/**/z', '/a/b/c/z', true],
    ['/a/**/z', '/a/b/c', false],
    ['/a?c', '/abc', true],
    ['/a?c', '/a/c', false],
    ['/products/[id]', '/products/[id]', true],
    ['/products/[id]', '/products/1', false],
    ['/products/[id]', '/products/d', true],
    ['**/[id]/edit', '/products/[id]/edit', true],
  ])('%s on %s is %s', (glob, path, expected) => {
    expect(match(glob, path)).toBe(expected);
  });

  // what the run left out, it left out with `matchesExcludeGlobs`: the reader of its report may say "left out" more often, never less
  const part = fc.constantFrom('/', 'a', 'b', '*', '**', '?', '.', '[ab]', 'ab');
  const piece = fc.constantFrom('/', 'a', 'b', 'A', '.', 'ab');
  const text = (of: fc.Arbitrary<string>) => fc.array(of, { maxLength: 6 }).map((parts) => `/${parts.join('')}`);

  it.prop([text(part).filter(isStoredGlob), text(piece)], { numRuns: 3000 })('matches every path that the glob of the run matched', (glob, path) => {
    if (matchesExcludeGlobs([glob], path)) expect(match(glob, path)).toBe(true);
  });

  it('answers for a hostile glob and a long path without stalling', () => {
    expect(match(`/${'*a'.repeat(99)}b`, `/${'a'.repeat(299)}`)).toBe(false);
  });

  it('says that it cannot tell once the work of one report is done', () => {
    const matcher = storedGlobsMatcher(Array.from({ length: 100 }, (_, i) => `/${'*a'.repeat(90)}${i}`));
    const answers = Array.from({ length: 200 }, (_, i) => matcher(`/${'a'.repeat(290)}-${i}`));
    expect([answers[0], answers.at(-1)]).toEqual([false, undefined]);
  });
});
