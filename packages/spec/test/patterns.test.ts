import { describe, expect, it } from 'vitest';
import { matchesPathGlobs, matchesRequestPattern, matchesTextPattern, parseRequestPattern } from '../src/index';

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
