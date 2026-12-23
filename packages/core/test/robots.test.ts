import { fc, it } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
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

  it.each([['Crawl-delay: 5'], ['Sitemap: /map.xml'], ['Host: example.test']])('ends the list of agents at %s, so the next group is not joined to it', (line) => {
    const text = `User-agent: *\n${line}\n\nUser-agent: badbot\nDisallow: /`;
    expect(allows(text, '/page')).toBe(true);
  });

  it('reads agent lines with only blank and comment lines between them as one group', () => {
    expect(allows('User-agent: *\n\n# the rest\nnot a record\nUser-agent: badbot\nDisallow: /', '/page')).toBe(false);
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

  it('finds a part that starts inside an attempt that failed', () => {
    expect(allows(star('Disallow: /*aab'), '/aaab')).toBe(false);
  });

  it('answers for a rule of many stars against a long path', () => {
    const text = star(`Disallow: /${'*a'.repeat(200)}*b`);
    expect(allows(text, `/${'a'.repeat(20_000)}`)).toBe(true);
  });
});

describe('parseRobots: what it takes of a file, and how long it needs', () => {
  it('takes 1,000 rules and no more', () => {
    const filler = Array.from({ length: 999 }, (_, i) => `Disallow: /r${i}/`);
    const text = star(...filler, 'Disallow: /last', 'Disallow: /over');
    expect([allows(text, '/r0/'), allows(text, '/last'), allows(text, '/over')]).toEqual([false, false, true]);
  });

  it('takes a pattern of 500 characters and none longer', () => {
    const [fits, over] = [`/${'p'.repeat(499)}`, `/${'q'.repeat(500)}`];
    const text = star(`Disallow: ${fits}`, `Disallow: ${over}`);
    expect([allows(text, fits), allows(text, over)]).toEqual([false, true]);
  });

  it('matches the first 2,000 characters of a path', () => {
    const text = star('Disallow: /*zzz');
    expect([allows(text, `/${'a'.repeat(1996)}zzz`), allows(text, `/${'a'.repeat(1997)}zzz`)]).toEqual([false, true]);
  });

  it('does not read the end of a path it cut as the end of the path', () => {
    const text = star('Disallow: /*a$');
    expect([allows(text, `/${'a'.repeat(1999)}`), allows(text, `/${'a'.repeat(2000)}b`)]).toEqual([false, true]);
  });

  it('matches 1,000 rules built to be slow against a long path in little time', () => {
    // a part that a search which starts over at each place compares almost whole every time; none of the 999 matches the
    // path, so the last of the 1,000 rules taken decides
    const text = star(...Array.from({ length: 999 }, () => `Allow: /*ab${'a'.repeat(495)}`), 'Disallow: /');
    const rules = parseRobots(text);
    const started = Date.now();
    expect(rules.allows(new URL(`/${'a'.repeat(60_000)}`, 'http://127.0.0.1/'))).toBe(false);
    // far above what a linear match needs here, and far below what a search that starts over needs
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

// a simpler model of the same rules, for short patterns and paths
const model = (pattern: string, path: string): boolean => {
  const anchored = pattern.endsWith('$');
  const literal = (anchored ? pattern.slice(0, -1) : pattern).split('*').map((part) => part.replace(/[$]/g, '\\$'));
  return new RegExp(`^${literal.join('.*')}${anchored ? '$' : ''}`).test(path);
};
// mostly one letter, so that a part and a path repeat themselves: where a search has to go on rather than start over
const run = (maxLength: number) => fc.array(fc.constantFrom('a', 'a', 'b'), { maxLength, size: 'max' }).map((chars) => chars.join(''));
const patterns = fc.tuple(fc.array(run(5), { minLength: 1, maxLength: 4, size: 'max' }), fc.constantFrom('', '$')).map(([parts, end]) => `/${parts.join('*')}${end}`);

describe('parseRobots: a Disallow matches', () => {
  it.prop([patterns, run(20).map((text) => `/${text}`)], { numRuns: 3000 })('what a regular expression of the same pattern matches', (rule, path) => {
    expect(allows(star(`Disallow: ${rule}`), path)).toBe(!model(rule, path));
  });
});
