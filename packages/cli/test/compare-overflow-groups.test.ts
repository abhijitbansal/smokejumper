/**
 * An earlier report keys each box that widens a page by its selector; a report of today keys boxes of one tag and edges as
 * one fix (D457). A comparison of the two pairs the same faults all the same: none is both fixed and new.
 */
import { describe, expect, it } from 'vitest';
import { groupKey, type Report } from '@smokejumper/core';
import { built, compareBuilt, NOW, shape, THEN, type BuiltPage } from './compare-built';

const box = (selector: string, tag = 'aside', leftEdge = 0, rightEdge = 399) => ({
  checkId: 'overflow' as const,
  target: `page-scroll:${selector}`,
  selector,
  message: `scrolls at ${selector}`,
  details: { kind: 'page-scroll', viewportWidth: 375, rightEdge, tag, leftEdge },
});

/** The report as it was written before: the group key of the selector, no tag, no left edge and no earlier key. */
const asBefore = (report: Report): Report => ({
  ...report,
  findings: report.findings.map((f) => {
    const { oldGroupKey: _key, tag: _tag, leftEdge: _left, ...details } = f.details ?? {};
    return { ...f, groupKey: groupKey('overflow', `page-scroll:${f.selector}`), details };
  }),
});

const page = (route: string, ...selectors: string[]): BuiltPage => ({ route, w: 375, path: '/p/7', raws: selectors.map((s) => box(s)) });
const NOTES = ['aside.tip', 'aside.caution', 'aside.warning'];
const PAGES = [page('/a', ...NOTES), page('/b', 'aside.note', 'aside.info', 'aside.danger'), page('/c', 'aside.success', 'aside:nth-of-type(3)', 'aside.important')];

const counts = (then: Report, now: Report) => {
  const c = shape(compareBuilt(then, now));
  return { fresh: c.fresh, fixed: c.fixed, still: c.still };
};

describe('a comparison with a report written before boxes were grouped by their edges', () => {
  it('counts nine rows of then and one row of now as one problem that is still there', () => {
    const then = asBefore(built(THEN, PAGES));
    const now = built(NOW, PAGES);
    expect([new Set(then.findings.map((f) => f.groupKey)).size, new Set(now.findings.map((f) => f.groupKey)).size]).toEqual([9, 1]);
    expect(counts(then, now)).toEqual({ fresh: [], fixed: [], still: 1 });
  });

  // the earlier report says nothing of edges, so its rows of elements that are gone stay rows of their own: fixed
  it('counts the elements that are gone from a loaded page as fixed, the rest as one problem that is still there, none as new', () => {
    const fixedOnTwo = PAGES.map((p, i) => (i === 0 ? p : { ...p, raws: [] }));
    expect(counts(asBefore(built(THEN, PAGES)), built(NOW, fixedOnTwo))).toEqual({
      fresh: [],
      fixed: [
        '/b scrolls at aside.danger',
        '/b scrolls at aside.info',
        '/b scrolls at aside.note',
        '/c scrolls at aside.important',
        '/c scrolls at aside.success',
        '/c scrolls at aside:nth-of-type(3)',
      ],
      still: 1,
    });
  });

  it('says the same when only the pages that still have it were loaded', () => {
    expect(counts(asBefore(built(THEN, PAGES)), built(NOW, [PAGES[0]!]))).toEqual({ fresh: [], fixed: [], still: 1 });
  });

  it('pairs a box whose route was renamed by the earlier key that the new report carries', () => {
    expect(counts(asBefore(built(THEN, [page('/p/7', 'aside.tip')])), built(NOW, [page('/p/[id]', 'aside.tip')]))).toEqual({ fresh: [], fixed: [], still: 1 });
  });

  it('pairs a renamed route between two reports of today too', () => {
    expect(counts(built(THEN, [page('/p/7', 'aside.tip')]), built(NOW, [page('/p/[id]', 'aside.tip')]))).toEqual({ fresh: [], fixed: [], still: 1 });
  });

  it('still says new for a box with other edges (control)', () => {
    const now = built(NOW, [{ route: '/a', w: 375, path: '/p/7', raws: [box('aside.tip'), box('table', 'table', 16, 610)] }]);
    expect(counts(asBefore(built(THEN, [page('/a', 'aside.tip')])), now)).toEqual({ fresh: ['/a scrolls at table'], fixed: [], still: 1 });
  });

  describe.each<[string, (report: Report) => Report]>([
    ['written before', asBefore],
    ['of today', (report) => report],
  ])('against an earlier report %s', (_name, asEarlier) => {
    const banner = box('div.banner', 'div');
    const loaded = (...chart: ReturnType<typeof box>[]): BuiltPage[] => [
      { route: '/a', w: 375, path: '/p/7', raws: [banner] },
      { route: '/b', w: 375, path: '/p/8', raws: chart },
    ];

    it('says new for an unlike div with the same edges on another route', () => {
      expect(counts(asEarlier(built(THEN, loaded())), built(NOW, loaded(box('div.chart', 'div'))))).toEqual({ fresh: ['/b scrolls at div.chart'], fixed: [], still: 1 });
    });

    it('says the same div on another route is the problem that is still there (control)', () => {
      expect(counts(asEarlier(built(THEN, loaded())), built(NOW, loaded(banner)))).toEqual({ fresh: [], fixed: [], still: 1 });
    });
  });

  it('still says fixed when every element of the problem is gone (control)', () => {
    expect(counts(asBefore(built(THEN, PAGES)), built(NOW, PAGES.map((p) => ({ ...p, raws: [] }))))).toMatchObject({ fresh: [], still: 0 });
    expect(shape(compareBuilt(asBefore(built(THEN, PAGES)), built(NOW, PAGES.map((p) => ({ ...p, raws: [] }))))).fixed).toHaveLength(9);
  });
});
