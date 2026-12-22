import { fc, it } from '@fast-check/vitest';
import { decodeUnreserved, matchesExcludeGlobs } from '@smokejumper/spec';
import { describe, expect } from 'vitest';
import { isStoredGlob, storedGlobsMatcher } from '../src/compare/stored-globs';

/** The globs of a stored report (D412), matched with no regular expression: a report is input. */
const match = (glob: string, path: string): boolean | undefined => storedGlobsMatcher([glob])(path);

describe('isStoredGlob', () => {
  it.each(['/admin/**', '**/logout*', '/a?c', '/products/[id]', '/[...slug]', '/@me/+x', '/**', '**', '/{admin,internal}/**', '/a/{b,c}', '/{,x}'])('takes %s', (glob) => {
    expect(isStoredGlob(glob)).toBe(true);
  });

  it.each([
    ['parentheses', '/(a|b)'],
    ['an extglob', '/+(a)'],
    ['a brace group with one item', '/{a}'],
    ['a star inside a brace group', '/{*,b}'],
    ['a star next to a brace group', '/{,a}*'],
    ['a brace group with an empty item after two stars', '/*/**/{,a}'],
    ['a brace range', '/{1..3}'],
    ['nested braces', '/{a,{b,c}}'],
    ['a brace group left open', '/{a,b'],
    ['more than 64 alternatives', '/{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}'],
    ['a double slash', '/a//b'],
    ['a backslash', '/a\\*'],
    ['a class that is no name', '/[!a]'],
    ['a range', '/[a-z]'],
    ['a bracket left open', '/[id'],
    ['a negation', '!/a'],
    ['three stars', '/***b'],
    ['two stars inside a segment', '/a**'],
    ['two segments of two stars in a row', '/*/**/**'],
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
    ['/{admin,internal}/**', '/internal/x', true],
    ['/{admin,internal}/**', '/other/x', false],
    ['/a/{b,c}/d', '/a/c/d', true],
    ['/a{,b}', '/a', true],
    ['/a{,b}', '/ab', true],
    ['/*', '/', false],
    ['/*', '/a', true],
    ['/*/**', '/', false],
    ['/a/*', '/a/', false],
    ['/a/*', '/a/b', true],
    ['/**/?', '/', false],
    ['/products/[id]', '/products/[id]', true],
    ['/products/[id]', '/products/1', false],
    ['/products/[id]', '/products/d', true],
    ['**/[id]/edit', '/products/[id]/edit', true],
  ])('%s on %s is %s', (glob, path, expected) => {
    expect(match(glob, path)).toBe(expected);
  });

  // What the run left out, it left out with `matchesExcludeGlobs`: the reader says the same of every path, in both directions. A path
  // with a bracket is the one exception: the run reads `[ab]` as a class, the reader also takes `[id]` as the name of a dynamic route.
  const part = fc.constantFrom('/', 'a', 'b', '*', '**', '?', '.', '[ab]', 'ab', '%61', '{a,b}', '{,a}');
  const piece = fc.constantFrom('/', 'a', 'b', 'A', '.', 'ab', '%61', '%2E', '-', '_');
  const text = (of: fc.Arbitrary<string>) => fc.array(of, { maxLength: 6 }).map((parts) => `/${parts.join('')}`);
  // a path of a report has no segment of dots only: a URL is written without them (picomatch never lets a star name one)
  const noDotSegment = (path: string): boolean => !decodeUnreserved(path).split('/').some((segment) => segment === '.' || segment === '..');
  // a path with an empty segment (`//`) is not told: the caller reads that as maybe left out
  const told = (path: string): boolean => noDotSegment(path) && !path.includes('//');

  it.prop([text(part).filter(isStoredGlob), text(piece).filter(told)], { numRuns: 20000 })('says what the run said of every path, in both directions', (glob, path) => {
    expect(match(glob, path)).toBe(matchesExcludeGlobs([glob], path));
  });

  it.prop([text(part).filter(isStoredGlob), text(fc.constantFrom('/', 'a', 'b', '[ab]', '[id]', '.')).filter(told)], { numRuns: 5000 })(
    'says left out of every path that the run left out, also when the path has a bracket',
    (glob, path) => {
      if (matchesExcludeGlobs([glob], path)) expect(match(glob, path)).toBe(true);
    },
  );

  it('does not tell for a path with an empty segment, so that it counts as maybe left out', () => {
    expect(match('/*', '//')).toBeUndefined();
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
