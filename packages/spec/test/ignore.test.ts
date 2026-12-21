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

describe('exclude of the config', () => {
  it('takes path globs and refuses a text that is none', () => {
    expect(resolve({ exclude: ['/admin/**', '**/print'] }).exclude).toEqual(['/admin/**', '**/print']);
    expect(() => resolve({ exclude: ['admin'] })).toThrow(/exclude\.0": must be a path glob that starts with \/ or \* \(got "admin"\)/);
  });
});
