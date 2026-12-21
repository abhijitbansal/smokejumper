import { describe, expect, it } from 'vitest';
import { isExcludeGlob, matchesRouteGlobs } from '../src';

describe('isExcludeGlob', () => {
  it.each([
    ['/admin', true],
    ['/admin/**', true],
    ['**/logout*', true],
    ['*.pdf', true],
    ['admin/**', false],
    ['', false],
  ])('%s is a glob an exclude takes: %s', (glob, expected) => {
    expect(isExcludeGlob(glob)).toBe(expected);
  });
});

describe('matchesRouteGlobs', () => {
  it.each<[string, string[], string, string | undefined, boolean]>([
    ['the route', ['/admin'], '/admin', undefined, true],
    ['under /**', ['/admin/**'], '/admin/users', undefined, true],
    ['the folder itself of /**', ['/admin/**'], '/admin', undefined, true],
    ['another route', ['/admin/**'], '/about', undefined, false],
    ['a dynamic route written as its pattern', ['/products/[id]'], '/products/[id]', '/products/1', true],
    ['a dynamic route by its concrete page', ['/products/1'], '/products/[id]', '/products/1', true],
    ['a dynamic route whose page is another', ['/products/2'], '/products/[id]', '/products/1', false],
    ['the path of the page, not the route', ['/app/admin'], '/admin', '/app/admin', true],
    ['the path with a trailing slash (D230)', ['/admin'], '/x', '/admin/', true],
    ['letter case (D304)', ['/admin'], '/Admin', undefined, true],
    ['no glob', [], '/admin', '/admin', false],
  ])('%s', (_name, globs, route, pathname, expected) => {
    expect(matchesRouteGlobs(globs, route, pathname)).toBe(expected);
  });
});
