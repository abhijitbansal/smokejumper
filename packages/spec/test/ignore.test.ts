import { describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../src/index';
import { matchTexts } from '../src/regex-limit';

// the real function, watched: which expressions are tried is all that shows of the time the others would take
vi.mock('../src/regex-limit', { spy: true });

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

  it.each(['/**/**', '/{,**}', '/{**,x}', '/!(q)/**', '/?(**)', '/?*?/**', '/!(admin)/**', '/!(admin|login)/**'])('%s matches nearly every route, so it is refused', (route) => {
    expect(() => resolve({ ignore: [rule(route)] })).toThrow(`"${route}" matches nearly every route`);
  });

  it('says that a glob which is written as every route is every route', () => {
    expect(() => resolve({ ignore: [rule('/**')] })).toThrow('"/**" is every route');
  });

  it.each([
    '/', '/admin/**', '/legal/*', '/[lang]/about', '/[lang]', '/[...slug]', '/products/[id]', '/**/print', '/a*', '/*/settings',
    '/*/*/**', '/*/**', '/**/*', '/??*/**', '/*/*/*/**',
  ])('%s names some routes', (route) => {
    expect(resolve({ ignore: [rule(route)] }).ignore[0]?.route).toBe(route);
  });
});

describe('a text of an ignore rule', () => {
  const rule = (match: string) => ({ check: 'console', match, reason });

  it.each(['/./', '/.+/', '/[^]/', '/\\S/', '/(?=.)/', '/\\w/', '/[a-z]/i', '/.{4,}/', '/[aeiou]/i', '/[a-z]{3}/', '/.{15}/', '/^.{13}/', '/^[^Z]/', '/e|a|i/', '/ /', 'e', 'a'])(
    '%s matches nearly every text the checks report, so it is refused',
    (match) => {
      expect(() => resolve({ ignore: [rule(match)] })).toThrow('matches nearly every text');
    },
  );

  it.each([
    'ResizeObserver', '/ResizeObserver loop/', '/\\d{3}/', 'o', '/deprecated/i', '/error/i', '/(ab)+/', '/[+*]+/', '/(\\+)+/', '/v\\d+\\.\\d+/', '/(\\w+) failed/',
    '/https:\\/\\/(\\w+\\.)*example\\.com/', '/(\\d+\\.)+\\d+/', '/(?:\\/[\\w-]+)+\\/static/', '/^(GET|POST) \\/api\\/(\\w+\\/)*status$/', '/chunk-([a-f0-9]+-)*vendor/', '/(a{1,3}){2,4}/',
  ])('%s is taken', (match) => {
    expect(resolve({ ignore: [rule(match)] }).ignore[0]?.match).toBe(match);
  });

  it('refuses an expression that takes more than the time limit on a short text, and says so', () => {
    expect(() => resolve({ ignore: [rule('/^(\\w+\\s?)*!$/')] })).toThrow('took too long');
  });
});

describe('several expressions of ignore rules that are too slow', () => {
  // each takes days on the empty text; a pattern that ran over the limit stays off for the process, so each has its own
  const slow = (times: number) => `/(?:c?|d?){${times}}\\b/`;

  // every expression tried costs the whole time limit, so 200 of them would hold the command for most of a minute
  it('tries none after the first, which the error names', () => {
    const ignore = [28, 29, 30].map((times) => ({ check: 'console', match: slow(times), reason }));

    expect(() => resolve({ ignore })).toThrow('ignore.0.match": took too long');

    const tried = vi.mocked(matchTexts).mock.calls.map(([pattern]) => pattern);
    expect(tried).toContain(slow(28));
    expect(tried.filter((pattern) => pattern === slow(29) || pattern === slow(30))).toEqual([]);
  });
});

describe('exclude of the config', () => {
  it('takes path globs and refuses a text that is none', () => {
    expect(resolve({ exclude: ['/admin/**', '**/print'] }).exclude).toEqual(['/admin/**', '**/print']);
    expect(() => resolve({ exclude: ['admin'] })).toThrow(/exclude\.0": must be a path glob that starts with \/ or \* \(got "admin"\)/);
  });
});
