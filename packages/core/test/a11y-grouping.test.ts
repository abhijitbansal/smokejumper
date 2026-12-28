/**
 * Accessibility findings that one fix repairs share a groupKey (D433): one colour pair, or one shape of selector. The
 * fingerprint is as before, and the key an earlier version made stays on the finding for one release.
 */
import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { a11yShape, buildReport, type Baseline, type IgnoreEntry, type Report } from '../src/index';
import { build, meta, outcome, raw, spec, type Raw } from './report-builder-helpers';

const node = (rule: string, selector: string, over: Partial<Raw> = {}, contrast?: { fg: string; bg: string }): Raw =>
  raw({ checkId: 'a11y', target: `${rule} ${selector}`, selector, details: { ruleId: rule, ...(contrast ? { contrast: { ratio: 2.16, needed: 4.5, ...contrast } } : {}) }, ...over });

const GREY = { fg: '#b0b0b0', bg: '#ffffff' };
const keys = (findings: Raw[]): number => new Set(build(findings).findings.map((f) => f.groupKey)).size;

// on one route the two would be one finding, since a fingerprint drops the host; on two they are two, and two rows
describe('links to two sites', () => {
  it('keeps them apart by the host', () => {
    expect(keys([node('link-name', 'a[href="https://one.example.test"]'), node('link-name', 'a[href="https://two.example.test"]', { route: '/b' })])).toBe(2);
  });
});

describe('a box over the page is one fix', () => {
  const box = (selector: string, over: Partial<Raw> = {}): Raw => raw({ checkId: 'layout', target: `covered:${selector}`, selector, details: { ruleId: 'covered' }, ...over });

  // where the box stands among the elements of its tag differs from route to route, and so does what it covers
  it('groups a box that a class or an id names by that name, whatever its place, route and covered text', () => {
    const faults = [box('div.banner:nth-of-type(2)'), box('div.banner:nth-of-type(5)', { route: '/b', message: 'covers something else' }), box('div.banner', { route: '/c' })];
    expect(keys(faults)).toBe(1);
    expect(keys([...faults, box('div.chat')])).toBe(2);
  });

  it('keeps two boxes apart that only their place tells apart', () => {
    expect(keys([box('div:nth-of-type(2)'), box('div:nth-of-type(3)')])).toBe(2);
  });
});

describe('a control that the keyboard cannot use is one fix on every page of a template', () => {
  const control = (rule: string, selector: string, over: Partial<Raw> = {}): Raw => raw({ checkId: 'keyboard', target: `${rule} ${selector}`, selector, details: { ruleId: rule }, ...over });

  it('groups it by the shape of its selector, and gives it no key of an earlier version, as there was none', () => {
    const faults = [control('unreachable', 'li.details_tab.details_tab_13_1'), control('unreachable', 'li.details_tab.details_tab_1_1', { route: '/b' })];
    expect(keys(faults)).toBe(1);
    expect(build(faults).findings.map((f) => f.details)).toEqual([{ ruleId: 'unreachable' }, { ruleId: 'unreachable' }]);
  });

  it('keeps two controls, two rules and two places with no name apart', () => {
    expect(keys([control('invisible-focus', 'input.minus:nth-of-type(1)'), control('invisible-focus', 'input.plus:nth-of-type(3)')])).toBe(2);
    expect(keys([control('unreachable', '#sort'), control('unreachable', '#filter')])).toBe(2);
    expect(keys([control('unreachable', 'div.tab'), control('invisible-focus', 'div.tab')])).toBe(2);
    expect(keys([control('unreachable', 'div:nth-of-type(2)'), control('unreachable', 'div:nth-of-type(3)')])).toBe(2);
  });
});

describe('one fix, one group', () => {
  it('groups contrast faults by their colour pair, whatever element and route', () => {
    const faults = [node('color-contrast', '.hero > p', {}, GREY), node('color-contrast', 'footer a', { route: '/b' }, GREY)];
    expect(keys(faults)).toBe(1);
    expect(keys([...faults, node('color-contrast', 'footer a:nth-child(2)', {}, { fg: '#b0b0b0', bg: '#000000' })])).toBe(2);
  });

  it('groups other faults by the shape of the selector, and keeps another shape and another rule apart', () => {
    const faults = [node('link-name', '#row-1 > li:nth-child(2) > a[href$="about"]'), node('link-name', '#row-2 > li:nth-child(5) > a[href$="team"]', { route: '/b' })];
    expect(keys(faults)).toBe(1);
    expect(keys([...faults, node('link-name', 'footer > a')])).toBe(2);
    expect(keys([...faults, node('image-alt', '#row-1 > li:nth-child(2) > a[href$="about"]')])).toBe(2);
  });

  // axe writes the shortest unique selector, often one id or one attribute: folding all of it would call two controls one fix
  it.each([
    ['label', '#email', '#search'],
    ['button-name', '#menu-toggle', '#cart'],
    ['label', '#email2', '#phone2'],
    ['select-name', '#sort_order', '#price_currency_choice'],
    ['select-name', 'select[name="color"]', 'select[name="size"]'],
    ['image-alt', 'img[src$="logo.png"]', 'img[src$="team-photo.jpg"]'],
    ['link-name', 'a[href$="about"]', 'a[href$="social.example.test/acme"]'],
    ['label', 'input[type="email"]', 'input[type="search"]'],
    ['button-name', 'button[data-testid="save"]', 'button[data-testid="cancel"]'],
    ['button-name', 'button:nth-child(1)', 'button:nth-child(2)'],
    ['label', '#1234 > #5', '#77 > #9'],
  ])('keeps two elements of rule %s apart: %s and %s', (rule, one, other) => {
    expect(keys([node(rule, one), node(rule, other)])).toBe(2);
  });

  it('groups the links to four authors in one byline as one fix', () => {
    const authors = ['anna', 'bert', 'cleo', 'dana'].map((name) => node('link-name', `.article-meta > a[href="/profile/${name}"]`, { route: `/${name}` }));
    expect(keys(authors)).toBe(1);
  });

  it.each([
    ['#hero > li:nth-child(2) > a[href$="about"]', '#hero > li:nth-child(*) > a[href=*]'],
    ['.card-12 .title', '.card-* .title'],
    ['#item_count_13_1', '#item_count_*_*'],
    ['div.css-1a2b3c > span', 'div.css-* > span'],
    ['body > main > section:nth-of-type(3) > article + article img', 'article + article img'],
    ['main h2', 'main h2'],
    ['[data-note="a b > c"] ~ p', '[data-note=*] ~ p'],
    ['#\\31 23 > b', '#* > b'],
    ['input[disabled]', 'input[disabled]'],
    ['html', 'html'],
    ['input[name="q"][type="search"]', 'input[name="q"][type="search"]'],
    ['nav a.tab[href="/x?y=1"]', 'nav a.tab[href=*]'],
    ['a[href="/about"]', 'a[href="/about"]'],
    // the host stays in the key: written without its `//`, which the key would otherwise drop with the host
    ['a[href="https://one.example.test"]', 'a[href="https:one.example.test"]'],
    ['div[role="tab"][aria-label="A > B"]', 'div[role="tab"][aria-label="A > B"]'],
  ])('reads the shape of %s as %s', (selector, shape) => {
    expect(a11yShape({ target: `rule ${selector}`, selector, details: { ruleId: 'rule' } })).toBe(shape);
  });

  // nothing but `*` would be left of these, so the finding's own target stands, as an earlier version keyed it
  it.each(['#1234', 'button[data-testid="save"]', 'a:nth-child(3)', '#77 > #9'])('keeps the whole target of %s', (selector) => {
    expect(a11yShape({ target: `rule ${selector}`, selector, details: { ruleId: 'rule' } })).toBe(`rule ${selector}`);
  });

  // a page chooses the selector, and axe sets no length limit
  it.each([
    ['escaped brackets', `#${'\\['.repeat(20_000)}`],
    ['unclosed attributes', '[a'.repeat(20_000)],
    ['unclosed positions', ':nth-child('.repeat(3_700)],
    ['spaces before nothing', `[a=${' '.repeat(40_000)}x`],
  ])('reads a selector of 40,000 characters of %s in under 200 ms', (_name, selector) => {
    const started = performance.now();
    const shape = a11yShape({ target: `rule ${selector}`, selector, details: { ruleId: 'rule' } });
    expect(performance.now() - started).toBeLessThan(200);
    expect(shape).toBe(`rule ${selector}`);
  });

  it('keeps two very long selectors apart that differ only at the end', () => {
    const long = `#${'a'.repeat(3_000)}`;
    expect(keys([node('label', `${long}x`), node('label', `${long}y`)])).toBe(2);
  });

  const compound = fc
    .tuple(
      fc.constantFrom('div', 'li', 'a', 'h2', ''),
      fc.array(fc.constantFrom('#a1', '.card-12', '.css-1a2b3c', ':nth-child(3)', ':nth-of-type(2n+1)', '[href="x y"]', '[data-n=\'7\']', '[open]'), { minLength: 1, maxLength: 3 }),
    )
    .map(([tag, rest]) => tag + rest.join(''));
  const selectors = fc
    .tuple(compound, fc.array(fc.tuple(fc.constantFrom(' ', ' > ', ' + ', ' ~ '), compound), { maxLength: 4 }))
    .map(([head, tail]) => head + tail.map(([combinator, part]) => combinator + part).join(''));

  prop.prop([selectors])('is its own shape, and has at most three parts with no number in an id, a class or a position', (selector) => {
    const shape = a11yShape({ target: selector, selector });
    expect(a11yShape({ target: shape, selector: shape })).toBe(shape);
    if (shape === selector) return;
    // attribute values may stay as they are written
    const bare = shape.replace(/\[[^\]]*\]/g, '[]');
    expect(bare.split(/ [>+~] | /).length).toBeLessThanOrEqual(3);
    expect(bare.replace(/(^| )h2/g, '$1h')).not.toMatch(/\d/);
  });
});

describe('what was saved under 0.4.0 still applies', () => {
  // both computed outside the code under test: sha256 of `a11y NUL /p1 NUL <target>` and of `a11y NUL <target> NUL color-contrast`
  const FINGERPRINT = '8acb4b2db438355b0dd17063e06dd91b0823016f50f1ac1ac0d0446ae7b839a9';
  const OLD_KEY = '0b5fcb21bb19d37939c02b650d83e816c77603abf498e2a6a40cf2dcce7a140d';
  const fault = node('color-contrast', '#hero > li:nth-child(2) > a', { route: '/p1' }, GREY);

  it('keeps the fingerprint, so a baseline written before still matches', () => {
    const baseline: Baseline = { version: 1, createdAt: '2026-12-01T00:00:00.000Z', entries: [{ fingerprint: FINGERPRINT, source: 'a11y', route: '/p1', message: 'm' }] };
    const [f] = build([fault], [spec('a', 'approved')], baseline).findings;
    expect([f!.fingerprint, f!.status, f!.gating]).toEqual([FINGERPRINT, 'baseline', false]);
  });

  it('carries the earlier groupKey beside the new one, on an accessibility finding only', () => {
    const [f] = build([fault]).findings;
    expect([f!.groupKey === OLD_KEY, f!.details!['oldGroupKey']]).toEqual([false, OLD_KEY]);
    expect(build([raw({})]).findings[0]!.details).toBeUndefined();
  });

  const entry = (key: string): IgnoreEntry => ({
    id: 'abcdefabcdef', scope: 'everywhere', key, check: 'a11y', rule: 'color-contrast', route: '/p1', message: 'm', reason: 'known', addedAt: '2026-12-01T00:00:00.000Z',
  });
  const ignored = (key: string): Array<Report['findings'][number]['status']> =>
    buildReport(outcome([fault]), meta, { baseline: null, specs: [spec('a', 'approved')], ignore: { rules: [], entries: [entry(key)] } }).findings.map((f) => f.status);

  it('applies an everywhere entry of the earlier key and of the new one, and no other', () => {
    expect(ignored(OLD_KEY)).toEqual(['suppressed']);
    expect(ignored(build([fault]).findings[0]!.groupKey!)).toEqual(['suppressed']);
    expect(ignored('0'.repeat(64))).toEqual(['new']);
  });
});
