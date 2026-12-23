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

describe('one fix, one group', () => {
  it('groups contrast faults by their colour pair, whatever element and route', () => {
    const faults = [node('color-contrast', '.hero > p', {}, GREY), node('color-contrast', 'footer a', { route: '/b' }, GREY)];
    expect(keys(faults)).toBe(1);
    expect(keys([...faults, node('color-contrast', 'footer a:nth-child(2)', {}, { fg: '#b0b0b0', bg: '#000000' })])).toBe(2);
  });

  it('groups other faults by the shape of the selector, and keeps another shape and another rule apart', () => {
    const faults = [node('link-name', '#hero > li:nth-child(2) > a[href$="about"]'), node('link-name', '#team > li:nth-child(5) > a[href$="team"]', { route: '/b' })];
    expect(keys(faults)).toBe(1);
    expect(keys([...faults, node('link-name', 'footer > a')])).toBe(2);
    expect(keys([...faults, node('image-alt', '#hero > li:nth-child(2) > a[href$="about"]')])).toBe(2);
  });

  it.each([
    ['#hero > li:nth-child(2) > a[href$="about"]', '#* > li:nth-child(*) > a[href=*]'],
    ['.card-12 .title', '.card-* .title'],
    ['div.css-1a2b3c > span', 'div.css-* > span'],
    ['body > main > section:nth-of-type(3) > article + article img', 'article + article img'],
    ['main h2', 'main h2'],
    ['[data-note="a b > c"] ~ p', '[data-note=*] ~ p'],
    ['#\\31 23 > b', '#* > b'],
    ['input[disabled]', 'input[disabled]'],
    ['html', 'html'],
  ])('reads the shape of %s as %s', (selector, shape) => {
    expect(a11yShape({ target: `rule ${selector}`, selector, details: { ruleId: 'rule' } })).toBe(shape);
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

  prop.prop([selectors])('has at most three parts, no digit outside a tag name, and is its own shape', (selector) => {
    const shape = a11yShape({ target: selector, selector });
    expect(shape.split(/ [>+~] | /).length).toBeLessThanOrEqual(3);
    expect(shape.replace(/(^| )h2/g, '$1h')).not.toMatch(/\d/);
    expect(a11yShape({ target: shape, selector: shape })).toBe(shape);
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
