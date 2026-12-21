import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/index';

const resolve = (extra: object) => resolveConfig({ baseURL: 'http://x', ...extra }, '/r', 'c.ts');
const reason = 'the partner draws it';

describe('ignore of the config', () => {
  it('takes a check and a reason with a rule, a route or a text', () => {
    const ignore = [
      { check: 'a11y', rule: 'color-contrast', reason },
      { check: 'overflow', route: '/embed/**', reason },
      { check: 'console', match: '/deprecated/i', reason },
    ];
    expect(resolve({ ignore }).ignore).toEqual(ignore);
  });

  it.each([
    ['no reason', { check: 'a11y', rule: 'color-contrast' }, /ignore\.0\.reason/],
    ['a blank reason', { check: 'a11y', rule: 'color-contrast', reason: '  ' }, /ignore\.0\.reason": must say why/],
    ['nothing but a check', { check: 'a11y', reason }, /needs at least one of rule, route and match/],
    ['every route', { check: 'a11y', route: '/**', reason }, /"\/\*\*" is every route/],
    ['the whole page as the text', { check: 'overflow', match: 'body', reason }, /ignore\.0\.match": needs at least one/],
    ['a text that matches anything', { check: 'console', match: '/.*/', reason }, /blanket suppressions are not allowed/],
    ['a page that did not load', { check: 'page', route: '/x', reason }, /must be one of overflow, .*leave it out with exclude/],
    ['an unknown key', { check: 'a11y', rulez: 'x', reason }, /ignore\.0/],
    ['a route that is no path', { check: 'a11y', route: 'admin', reason }, /must be a path glob that starts with \//],
  ])('refuses %s', (_what, entry, message) => {
    expect(() => resolve({ ignore: [entry] })).toThrow(message);
  });
});

describe('a route of an ignore rule', () => {
  const rule = (route: string) => ({ check: 'a11y', route, reason });

  it.each(['/**/**', '/{,**}', '/{**,x}', '/!(q)/**', '/?(**)', '/***', '/!(zzz)', '/**?(x)', '/**/*', '/*/**', '/**/', '/+(*)'])('%s is every route, however it is written', (route) => {
    expect(() => resolve({ ignore: [rule(route)] })).toThrow(`"${route}" is every route`);
  });

  it.each(['/', '/admin/**', '/legal/*', '/[lang]/about', '/[lang]', '/[...slug]', '/products/[id]', '/**/print', '/a*', '/*/settings'])('%s names some routes', (route) => {
    expect(resolve({ ignore: [rule(route)] }).ignore[0]?.route).toBe(route);
  });
});

describe('a text of an ignore rule', () => {
  const rule = (match: string) => ({ check: 'console', match, reason });

  it.each(['/./', '/.+/', '/[^]/', '/\\S/', '/(?=.)/', '/\\w/', '/[a-z]/i', '/.{4,}/'])('%s matches anything', (match) => {
    expect(() => resolve({ ignore: [rule(match)] })).toThrow('blanket suppressions are not allowed');
  });

  it.each(['ResizeObserver', '/ResizeObserver loop/', '/\\d{3}/', 'e', 'a', '/deprecated/i', '/error/i', '/(ab)+/', '/[+*]+/', '/(\\+)+/', '/v\\d+\\.\\d+/', '/(\\w+) failed/'])('%s is taken', (match) => {
    expect(resolve({ ignore: [rule(match)] }).ignore[0]?.match).toBe(match);
  });

  it.each(['/(a+)+$/', '/(\\d*)*x/', '/(?:a|b+){2,}/', '/^(\\w+\\s?)*$/', '/([a-z]+)*!/'])('%s can take very long, so it is refused with why', (match) => {
    expect(() => resolve({ ignore: [rule(match)] })).toThrow('repeats a group that itself repeats, which can take very long');
  });
});

describe('exclude of the config', () => {
  it('takes path globs and refuses a text that is none', () => {
    expect(resolve({ exclude: ['/admin/**', '**/print'] }).exclude).toEqual(['/admin/**', '**/print']);
    expect(() => resolve({ exclude: ['admin'] })).toThrow(/exclude\.0": must be a path glob that starts with \/ or \* \(got "admin"\)/);
  });
});
