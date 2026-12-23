/**
 * One cause, one row (D457): a page that scrolls sideways because of boxes of one tag with the same edges at the same width
 * is one fix, whatever their classes and routes. The fingerprint of each finding and every saved `ignore` entry stay.
 */
import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { buildReport, type IgnoreEntry, type Report } from '../src/index';
import { build, meta, outcome, raw, spec, type Raw } from './report-builder-helpers';

/** sha256 of `overflow NUL /a NUL page-scroll:aside.tip`, computed outside the code under test. */
const FINGERPRINT = '2362a03eeb36f67135de781f45994128b24d5b6497eb39ba301cbf90c864f836';
/** sha256 of `overflow NUL page-scroll:<selector> NUL ''`: the key of before. */
const OLD_TIP_KEY = '616f1e57dc7c74d3fdcdcbee9b43504534ebacb2741cd86fa970d0c612dd473a';
const OLD_CAUTION_KEY = '8b7f2549c016a0f512a955d22694bbea7b1562ccdbfe07a3c49199460d1a99ea';
/** sha256 of `overflow NUL page-scroll aside 0..399 at 375 NUL ''`. */
const BOX_KEY = '020c8326444160a01dff02d27e6b8f106c82db0ad585a0ce76e0fc11d1bde10b';

interface Box {
  tag?: string;
  left?: number;
  right?: number;
  width?: number;
}

/** A page-scroll finding as the overflow check writes it; an element the page could not be asked about has no tag and no left edge. */
function box(selector: string, { tag = 'aside', left = 0, right = 399, width = 375 }: Box = {}, over: Partial<Raw> = {}): Raw {
  const route = over.route ?? '/a';
  return raw({
    route,
    url: `http://localhost:3100${route}`,
    target: `page-scroll:${selector}`,
    selector,
    viewport: width,
    message: `Page scrolls sideways at ${width}px: ${selector} extends past the right edge (to ${right}px)`,
    details: { kind: 'page-scroll', viewportWidth: width, rightEdge: right, tag, leftEdge: left },
    ...over,
  });
}

const keys = (raws: Raw[]): Array<string | undefined> => build(raws).findings.map((f) => f.groupKey);
const distinct = (raws: Raw[]): number => new Set(keys(raws)).size;

const NOTES: ReadonlyArray<readonly [route: string, selector: string]> = [
  ['/a', 'aside.tip'],
  ['/a', 'aside.caution'],
  ['/b', 'aside.warning'],
  ['/b', 'aside:nth-of-type(3)'],
  ['/c', 'aside.note'],
  ['/d', 'aside.info'],
  ['/e', 'aside.danger'],
  ['/f', 'aside.success'],
  ['/f', 'aside.important'],
];

describe('groupKey of a page that scrolls sideways', () => {
  it('is one for nine notes of eight classes on six routes, and every finding and its own selector stay', () => {
    const r = build(NOTES.map(([route, selector]) => box(selector, {}, { route })));
    expect(new Set(r.findings.map((f) => f.groupKey))).toEqual(new Set([BOX_KEY]));
    expect(r.findings.map((f) => `${f.route} ${f.selector}`).sort()).toEqual(NOTES.map(([route, selector]) => `${route} ${selector}`).sort());
  });

  it('leaves the fingerprint as it was, and keeps the key of before beside the new one', () => {
    const [f] = build([box('aside.tip')]).findings;
    expect([f!.fingerprint, f!.details!['oldGroupKey'], f!.details!['leftEdge']]).toEqual([FINGERPRINT, OLD_TIP_KEY, 0]);
  });

  it('keeps a table and a note that stick out differently apart, on one route', () => {
    expect(distinct([box('table', { tag: 'table', left: 16, right: 610 }), box('aside.tip')])).toBe(2);
  });

  it.each<[string, Box]>([
    ['another tag', { tag: 'div' }],
    ['a left edge one pixel off', { left: 1 }],
    ['a right edge one pixel off', { right: 400 }],
    ['another viewport width', { width: 390 }],
  ])('keeps two boxes apart that differ only by %s', (_name, other) => {
    expect(distinct([box('aside.tip', {}, { route: '/a' }), box('aside.caution', other, { route: '/b' })])).toBe(2);
  });

  // the whole page stands for no one element, and a report of an earlier check names neither tag nor left edge
  it.each<[string, Raw['details']]>([
    ['the whole page', { kind: 'page-scroll', viewportWidth: 375, rightEdge: 399 }],
    ['a finding with no left edge', { kind: 'page-scroll', viewportWidth: 375, rightEdge: 399, tag: 'aside' }],
    ['a finding with no tag', { kind: 'page-scroll', viewportWidth: 375, rightEdge: 399, leftEdge: 0 }],
    ['a clipped text', { kind: 'clip', viewportWidth: 375, rightEdge: 399, leftEdge: 0, tag: 'aside' }],
  ])('keeps the key of before for %s', (_name, details) => {
    const [f] = build([box('aside.tip', {}, { details })]).findings;
    expect([f!.groupKey, f!.details!['oldGroupKey']]).toEqual([OLD_TIP_KEY, undefined]);
  });

  it('keeps the key of before for a finding of another check that holds the same details', () => {
    const [f] = build([box('aside.tip', {}, { checkId: 'console' })]).findings;
    expect(f!.details!['oldGroupKey']).toBeUndefined();
  });

  it('takes the edges and the width of the narrowest screen, in whatever order the passes ended', () => {
    const narrow = box('aside.tip', { right: 399, width: 375 });
    const wide = box('aside.tip', { right: 790, width: 768 });
    expect([keys([narrow, wide]), keys([wide, narrow])]).toEqual([[BOX_KEY], [BOX_KEY]]);
  });

  it('joins a route seen at two widths with a route seen at the narrow one only', () => {
    const both = [box('aside.tip', {}, { route: '/a' }), box('aside.tip', { right: 790, width: 768 }, { route: '/a' })];
    expect(distinct([...both, box('aside.caution', {}, { route: '/b' })])).toBe(1);
  });

  it('takes them from the screen that has them, when a narrower one could name no element', () => {
    const unnamed = box('aside.tip', {}, { viewport: 320, details: { kind: 'page-scroll', viewportWidth: 320, rightEdge: 399 } });
    expect(keys([unnamed, box('aside.tip')])).toEqual([BOX_KEY]);
  });

  prop.prop([
    fc.stringMatching(/^[a-z]{1,8}$/),
    fc.stringMatching(/^[a-z]{1,8}$/),
    fc.stringMatching(/^\/[a-z]{1,8}$/),
    fc.stringMatching(/^\/[a-z]{1,8}$/),
  ])('never depends on the class or the route', (one, two, here, there) => {
    expect(distinct([box(`aside.${one}`, {}, { route: here }), box(`aside.${two}`, {}, { route: there })])).toBe(1);
  });
});

describe('an everywhere entry on a page that scrolls sideways', () => {
  const entry = (key: string): IgnoreEntry => ({
    id: 'abcdefabcdef', scope: 'everywhere', key, check: 'overflow', route: '/a', message: 'm', reason: 'known', addedAt: '2026-12-01T00:00:00.000Z',
  });
  const statuses = (key: string): Array<[string | undefined, Report['findings'][number]['status']]> =>
    buildReport(outcome([box('aside.tip'), box('aside.caution', {}, { route: '/b' })]), meta, {
      baseline: null,
      specs: [spec('a', 'approved')],
      ignore: { rules: [], entries: [entry(key)] },
    })
      .findings.map((f): [string | undefined, Report['findings'][number]['status']] => [f.selector, f.status])
      .sort();

  it('covers what it covered when it names the key of before: that element, not the others of the group', () => {
    expect([statuses(OLD_TIP_KEY), statuses(OLD_CAUTION_KEY)]).toEqual([
      [['aside.caution', 'new'], ['aside.tip', 'suppressed']],
      [['aside.caution', 'suppressed'], ['aside.tip', 'new']],
    ]);
  });

  it('covers the whole group when it names the key of today', () => {
    expect(statuses(BOX_KEY)).toEqual([['aside.caution', 'suppressed'], ['aside.tip', 'suppressed']]);
  });
});
