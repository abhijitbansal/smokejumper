import { describe, expect, it } from 'vitest';
import {
  BLANKET_REASON,
  matchesExcludeGlobs,
  matchesPathGlobs,
  matchesRequestPattern,
  matchesTextPattern,
  parsePerfPattern,
  parseRequestPattern,
  pathGlobMatcher,
  perfPatternProblem,
} from '../src/index';

describe('request patterns', () => {
  it('matches method, path and status', () => {
    const p = parseRequestPattern('GET /api/orders 401');
    expect(p).toEqual({ method: 'GET', pathGlob: '/api/orders', statuses: [401] });
    expect(matchesRequestPattern(p, { method: 'GET', url: 'http://x/api/orders?u=1', status: 401 })).toBe(true);
    expect(matchesRequestPattern(p, { method: 'GET', url: 'http://x/api/orders?u=1', status: 500 })).toBe(false);
    expect(matchesRequestPattern(p, { method: 'POST', url: 'http://x/api/orders', status: 401 })).toBe(false);
  });
  it('supports globs, several statuses and no method', () => {
    const g = parseRequestPattern('/api/cart/*');
    expect(matchesRequestPattern(g, { method: 'GET', url: 'http://x/api/cart/poll' })).toBe(true);
    expect(matchesRequestPattern(g, { method: 'GET', url: 'http://x/api/cart/a/b' })).toBe(false);
    expect(parseRequestPattern('GET /a 401,404').statuses).toEqual([401, 404]);
  });
  it('honours a query only when the pattern has one', () => {
    const q = parseRequestPattern('GET /api/x?page=1');
    expect(matchesRequestPattern(q, { method: 'GET', url: 'http://x/api/x?page=1' })).toBe(true);
    expect(matchesRequestPattern(q, { method: 'GET', url: 'http://x/api/x?page=2' })).toBe(false);
  });
  it('rejects blanket and malformed patterns', () => {
    for (const bad of ['*', '**', '/*', '/**', 'GET /**', 'GET *', '', 'GET', 'api/orders', 'GET /a b c']) {
      expect(() => parseRequestPattern(bad), bad).toThrow();
    }
    expect(() => parseRequestPattern('GET /**')).toThrow(/D28/);
  });
});

describe('matchesTextPattern', () => {
  it('treats /re/ as a regex and honours flags', () => {
    expect(matchesTextPattern('/ResizeObserver loop/', 'ResizeObserver loop completed')).toBe(true);
    expect(matchesTextPattern('/abc/i', 'xxABCxx')).toBe(true);
    expect(matchesTextPattern('/abc/', 'xxABCxx')).toBe(false);
  });
  it('treats anything else as a case-sensitive substring', () => {
    expect(matchesTextPattern('loop', 'a loop b')).toBe(true);
    expect(matchesTextPattern('Loop', 'a loop b')).toBe(false);
    expect(matchesTextPattern('', 'anything')).toBe(false);
  });
  it('reads the whole of a long text, as 0.3 did: an anchored expression sees the end, and the end only', () => {
    const long = `${'x'.repeat(2100)}needle`;
    expect(matchesTextPattern('/needle$/', long)).toBe(true);
    expect(matchesTextPattern('/needle/', long)).toBe(true);
    expect(matchesTextPattern('/^x+$/', `${'x'.repeat(2000)} TypeError`)).toBe(false);
  });
});

describe('matchesPathGlobs', () => {
  it('matches logout-style globs against pathnames with or without a leading slash', () => {
    const globs = ['**/logout*', '**/sign-out*'];
    expect(matchesPathGlobs(globs, '/logout')).toBe(true);
    expect(matchesPathGlobs(globs, '/account/logout')).toBe(true);
    expect(matchesPathGlobs(globs, '/sign-out')).toBe(true);
    expect(matchesPathGlobs(globs, '/products')).toBe(false);
    expect(matchesPathGlobs([], '/x')).toBe(false);
  });
});

describe('pathGlobMatcher (a glob compiled once, matching as matchesPathGlobs does)', () => {
  it.each([
    [['**/logout*', '**/sign-out*'], '/account/logout', {}],
    [['**/logout*', '**/sign-out*'], '/products', {}],
    [['/p/**'], '/p/1', {}],
    [['/p/**'], '/checkout', {}],
    [['/p/*'], '/p/1/2', {}],
    [['/Admin/**'], '/admin/users', { nocase: true }],
    [['/Admin/**'], '/admin/users', {}],
    [['/.hidden/*'], '/.hidden/x', {}],
    [[], '/x', {}],
  ] as const)('%j against %s %j gives what matchesPathGlobs gives', (globs, pathname, options) => {
    expect(pathGlobMatcher(globs, options)(pathname)).toBe(matchesPathGlobs(globs, pathname, options));
  });

  it('is true for a path a glob names and false for one it does not (the two functions are not both wrong)', () => {
    const match = pathGlobMatcher(['/p/**']);
    expect(match('/p/1')).toBe(true);
    expect(match('/checkout')).toBe(false);
    // the same matcher answers any number of paths
    expect(match('/p/2')).toBe(true);
  });
});

describe('matchesExcludeGlobs (an exclude names a page, with or without its trailing slash)', () => {
  it.each([
    ['a glob without a slash excludes the slash form', ['/admin'], '/admin/', true],
    ['a glob without a slash excludes the form it names', ['/admin'], '/admin', true],
    ['a wildcard excludes a child written with a trailing slash', ['/admin/*'], '/admin/x/', true],
    ['a wildcard excludes a child written without it', ['/admin/*'], '/admin/x', true],
    ['several trailing slashes are one', ['/admin'], '/admin//', true],
    ['a deeper path is not the page the glob names', ['/admin'], '/admin/users/', false],
    ['a sibling that only shares the letters is not excluded', ['/admin'], '/administer/', false],
    ['the home page is only matched by a glob for the home page', ['/admin'], '/', false],
    ['a glob that names the home page excludes it', ['/'], '/', true],
    ['a glob written with the slash still matches the slash form', ['/admin/'], '/admin/', true],
    ['no globs exclude nothing', [], '/admin/', false],
  ] as const)('%s', (_name, globs, pathname, expected) => {
    expect(matchesExcludeGlobs(globs, pathname)).toBe(expected);
  });

  it('matchesExcludeGlobs matches a glob in any letter case', () => {
    expect(matchesExcludeGlobs(['**/logout*'], '/Account/Logout')).toBe(true);
    expect(matchesExcludeGlobs(['/Admin/**'], '/admin/users')).toBe(true);
    expect(matchesExcludeGlobs(['**/logout*'], '/account/login')).toBe(false);
  });

  it.each([
    ['a letter that is written as an escape', ['/admin/**'], '/%61dmin/x', true],
    ['an escape in a middle segment, in capitals', ['/admin/users'], '/admin/%75sers', true],
    ['a hyphen, a dot and a digit written as escapes', ['/a-b.c/1'], '/a%2Db%2Ec/%31', true],
    ['a built-in logout glob read through an escape', ['**/logout*'], '/%6cogout', true],
    ['a slash that is written as an escape is no separator, so it names no deeper page', ['/admin/**'], '/%2Fadmin/x', false],
    ['a path with an escape that is not excluded', ['/admin/**'], '/%61bout/x', false],
    ['an escape that is no escape', ['/admin/**'], '/%zzadmin', false],
  ] as const)('reads %s as the page it names, once as written and once with the unreserved characters decoded', (_name, globs, pathname, expected) => {
    expect(matchesExcludeGlobs(globs, pathname)).toBe(expected);
  });

  it.each([
    ['a doubled slash at the start', ['/admin/**'], '//admin/x', true],
    ['runs of slashes inside the path', ['/admin/users'], '/admin///users', true],
    ['a doubled slash before a letter that is written as an escape', ['/admin/**'], '//%61dmin/x', true],
    ['a doubled slash in a path that is not excluded', ['/admin/**'], '//about/x', false],
    ['a slash that is written as an escape beside a real one', ['/admin/**'], '//%2Fadmin/x', false],
  ] as const)('reads %s as a server that folds runs of slashes does', (_name, globs, pathname, expected) => {
    expect(matchesExcludeGlobs(globs, pathname)).toBe(expected);
  });

  it('leaves matchesPathGlobs as it was: the slash form is not the page without it', () => {
    expect(matchesPathGlobs(['/admin'], '/admin/')).toBe(false);
  });
});

describe('request pattern grammar details', () => {
  it('parses a lone path, a method and path, and trailing statuses', () => {
    expect(parseRequestPattern('/api/x')).toEqual({ pathGlob: '/api/x' });
    expect(parseRequestPattern('  POST   /api/x  ')).toEqual({ method: 'POST', pathGlob: '/api/x' });
    expect(parseRequestPattern('/api/x 404')).toEqual({ pathGlob: '/api/x', statuses: [404] });
    expect(parseRequestPattern('DELETE /api/x 401,403,404')).toEqual({ method: 'DELETE', pathGlob: '/api/x', statuses: [401, 403, 404] });
  });

  it('does not treat a lowercase word or an unknown capitalised word as a method', () => {
    expect(() => parseRequestPattern('get /api/x')).toThrow(/invalid request pattern/);
    expect(() => parseRequestPattern('FETCH /api/x')).toThrow(/invalid request pattern/);
  });

  it('rejects malformed status lists', () => {
    for (const bad of ['/api/x 40', '/api/x 4040', '/api/x 404,', '/api/x 404,40', '/api/x abc']) {
      expect(() => parseRequestPattern(bad), bad).toThrow(/invalid request pattern/);
    }
  });

  it('explains what was wrong in the message', () => {
    expect(() => parseRequestPattern('   ')).toThrow('request pattern is empty');
    expect(() => parseRequestPattern('api/x')).toThrow('the path glob must start with "/"');
    expect(() => parseRequestPattern('GET /a b')).toThrow('expected [METHOD ]<path-glob>[ <status>[,<status>...]], for example "GET /api/orders 401"');
  });

  it('matches a request only when method, status and path all agree', () => {
    const p = parseRequestPattern('GET /api/x 404,410');
    expect(matchesRequestPattern(p, { method: 'get', url: 'http://h/api/x', status: 410 })).toBe(true);
    expect(matchesRequestPattern(p, { method: 'GET', url: 'http://h/api/x' })).toBe(false);
    expect(matchesRequestPattern(p, { method: 'GET', url: 'http://h/api/x', status: 200 })).toBe(false);
    expect(matchesRequestPattern(p, { method: 'GET', url: 'http://h/api/y', status: 404 })).toBe(false);
    expect(matchesRequestPattern(parseRequestPattern('/api/x'), { method: 'PUT', url: 'http://h/api/x', status: 500 })).toBe(true);
  });

  it('matches dot-files and nested wildcards, and a relative or malformed URL does not throw', () => {
    expect(matchesRequestPattern(parseRequestPattern('/api/**'), { method: 'GET', url: 'http://h/api/.hidden/a' })).toBe(true);
    expect(matchesRequestPattern(parseRequestPattern('/api/x'), { method: 'GET', url: '/api/x' })).toBe(true);
    expect(matchesRequestPattern(parseRequestPattern('/api/x'), { method: 'GET', url: 'http://[bad' })).toBe(false);
  });
});

describe('text pattern details', () => {
  it('an invalid /regex/ matches nothing instead of throwing', () => {
    expect(matchesTextPattern('/(/', 'anything (')).toBe(false);
  });
  it('a regex with slashes inside, and one with no flags, work', () => {
    expect(matchesTextPattern('/a\\/b/', 'a/b')).toBe(true);
    expect(matchesTextPattern('/^abc$/', 'abc')).toBe(true);
    expect(matchesTextPattern('/^abc$/', 'xabc')).toBe(false);
  });
});

describe('blanket pattern guards (D28)', () => {
  it('rejects whitespace-padded and capitalised blanket selectors and globs in a spec', async () => {
    const { parseSpec } = await import('../src/index');
    const spec = (checks: string) => `---\nroute: /x\npurpose: p\nchecks:\n${checks}---\n`;
    for (const sel of ['" BODY "', '" Html"', '":ROOT"']) {
      expect(() => parseSpec(spec(`  overflow:\n    ignore: [${sel}]\n`), '/r/x.md', '/r'), sel).toThrow(/D28/);
    }
    for (const glob of ['" /** "', '"**"', '"/*"']) {
      expect(() => parseSpec(spec(`  broken-links:\n    ignore: [${glob}]\n`), '/r/x.md', '/r'), glob).toThrow(/D28/);
    }
  });

  it('rejects empty and whitespace-only console patterns, regexes matching the empty string, and invalid regexes', async () => {
    const { parseSpec } = await import('../src/index');
    const spec = (p: string) => `---\nroute: /x\npurpose: p\nchecks:\n  console:\n    ignore: [${p}]\n---\n`;
    expect(() => parseSpec(spec('"   "'), '/r/x.md', '/r')).toThrow('pattern is empty');
    expect(() => parseSpec(spec('"/a*/"'), '/r/x.md', '/r')).toThrow(/D28/);
    expect(() => parseSpec(spec('"/(/"'), '/r/x.md', '/r')).toThrow(/invalid regular expression/);
    expect(() => parseSpec(spec('"/abc/"'), '/r/x.md', '/r')).not.toThrow();
  });
});

describe('checks.perf.ignore patterns', () => {
  it.each([
    ['large-js /vendor/**', { rule: 'large-js', glob: '/vendor/**' }],
    ['  heavy-page  ', { rule: 'heavy-page' }],
    ['slow-api   /api/report', { rule: 'slow-api', glob: '/api/report' }],
  ])('parsePerfPattern(%j)', (pattern, expected) => expect(parsePerfPattern(pattern)).toEqual(expected));

  it.each([
    ['large-js /vendor/**', null],
    ['budget-lcp', null],
    ['*', `"*": ${BLANKET_REASON}`],
    ['* /a', `"* /a": ${BLANKET_REASON}`],
    ['large-js **', `"large-js **": ${BLANKET_REASON}`],
    [
      'big-js /a',
      '"big-js /a": unknown perf rule "big-js"; accepted: oversized-image, uncompressed-text, no-cache-static, large-js, heavy-page, slow-api, render-blocking, lazy-offscreen, unused-js, slow-load, slow-request, budget-lcp, budget-cls, budget-transfer, budget-requests',
    ],
  ])('perfPatternProblem(%j)', (pattern, expected) => expect(perfPatternProblem(pattern)).toBe(expected));
});
