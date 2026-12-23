import { describe, expect, it } from 'vitest';
import { parseRobots } from '../src/robots';

const allows = (text: string, path: string): boolean => parseRobots(text).allows(new URL(path, 'http://127.0.0.1/'));
const star = (...rules: string[]): string => ['User-agent: *', ...rules].join('\n');

describe('parseRobots: which group applies', () => {
  it('takes the group of smokejumper over the one of every agent, whatever the case of its name', () => {
    const text = 'User-agent: *\nDisallow: /all\n\nUser-agent: SmokeJumper\nDisallow: /ours';
    expect([allows(text, '/all'), allows(text, '/ours')]).toEqual([true, false]);
  });

  it('takes the group of every agent when none names smokejumper, and none of another agent', () => {
    const text = 'User-agent: otherbot\nDisallow: /other\n\nUser-agent: *\nDisallow: /all';
    expect([allows(text, '/other'), allows(text, '/all')]).toEqual([true, false]);
  });

  it('reads agent lines in a row as one group, and joins two groups of the same agent', () => {
    const text = 'User-agent: otherbot\nUser-agent: smokejumper\nDisallow: /a\nSitemap: /map.xml\nDisallow: /b\n\nUser-agent: smokejumper\nDisallow: /c';
    expect(['/a', '/b', '/c', '/d'].map((path) => allows(text, path))).toEqual([false, false, false, true]);
  });

  it('has no rule without a group, and ignores comments, a byte order mark and the case of the keys', () => {
    expect(allows('Disallow: /', '/a')).toBe(true);
    expect(allows('\uFEFF# all\r\nUSER-AGENT: * # every one\r\nDISALLOW: /a # this', '/a')).toBe(false);
    expect(allows(star('Disallow: /a # /b'), '/b')).toBe(true);
  });
});

describe('parseRobots: which rule wins', () => {
  it('matches a rule from the start of the path, with the query', () => {
    const text = star('Disallow: /private', 'Disallow: /find?sort=');
    expect(['/private', '/private-area/x', '/a/private', '/find?sort=up', '/find?q=1'].map((path) => allows(text, path))).toEqual([false, false, true, false, true]);
  });

  it('takes the longest rule, and Allow when two are as long', () => {
    const text = star('Disallow: /shop', 'Allow: /shop/public', 'Disallow: /tie', 'Allow: /tie');
    expect(['/shop/cart', '/shop/public/1', '/tie'].map((path) => allows(text, path))).toEqual([false, true, true]);
  });

  it('reads * as any text and $ as the end', () => {
    const text = star('Disallow: /*/edit', 'Disallow: /*.pdf$');
    expect(['/a/edit', '/a/b/edit/more', '/edit', '/file.pdf', '/file.pdf?x=1', '/x.pdf/y'].map((path) => allows(text, path))).toEqual([false, false, true, false, true, true]);
  });

  it('matches $ against the last place the text before it can be', () => {
    expect([allows(star('Disallow: /*ab$'), '/ab-ab'), allows(star('Disallow: /a*a$'), '/a')]).toEqual([false, true]);
  });

  it('leaves everything allowed for an empty Disallow, and nothing for Disallow: /', () => {
    expect([allows(star('Disallow:'), '/a'), allows(star('Disallow: /'), '/a')]).toEqual([true, false]);
  });

  it('matches a percent-encoded path against the rule however either is written', () => {
    const text = star('Disallow: /caf\u00e9', 'Disallow: /%7Ehome', 'Disallow: /a%2fb');
    expect(['/caf%C3%A9', '/~home', '/a%2Fb', '/a/b'].map((path) => allows(text, path))).toEqual([false, false, false, true]);
  });

  it('answers for a rule of many stars against a long path', () => {
    const text = star(`Disallow: /${'*a'.repeat(5000)}*b`);
    expect(allows(text, `/${'a'.repeat(20_000)}`)).toBe(true);
  });
});
