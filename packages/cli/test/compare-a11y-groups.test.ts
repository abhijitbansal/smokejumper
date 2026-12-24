/**
 * A report of 0.4.0 keyed each accessibility finding by its selector; a report of today keys it by what one fix repairs
 * (D433). A comparison of the two pairs the same faults all the same.
 */
import { describe, expect, it } from 'vitest';
import { groupKey, type Report } from '@smokejumper/core';
import { built, compareBuilt, NOW, shape, THEN, type BuiltPage } from './compare-built';

const GREY = { ratio: 2.16, needed: 4.5, fg: '#b0b0b0', bg: '#ffffff' };
const fault = (selector: string) => ({
  checkId: 'a11y' as const,
  target: `color-contrast ${selector}`,
  selector,
  message: `low contrast at ${selector}`,
  details: { ruleId: 'color-contrast', contrast: GREY },
});

/** The report as 0.4.0 wrote it: the group key of the selector, and no earlier key beside it. */
const asBefore = (report: Report): Report => ({
  ...report,
  findings: report.findings.map((f) => {
    const { oldGroupKey: _old, ...details } = f.details ?? {};
    return { ...f, groupKey: groupKey('a11y', `color-contrast ${f.selector}`, 'color-contrast'), details };
  }),
});

const counts = (then: Report, now: Report) => {
  const c = shape(compareBuilt(then, now));
  return { fresh: c.fresh, fixed: c.fixed, still: c.still };
};

describe('a comparison with a report of the earlier group keys', () => {
  const page = (route: string, ...selectors: string[]): BuiltPage => ({ route, w: 375, path: '/p/7', raws: selectors.map(fault) });

  it('pairs the faults of one route by fingerprint: two rows then are one problem now, neither new nor fixed', () => {
    const then = asBefore(built(THEN, [page('/p/7', '.a', '.b')]));
    expect(counts(then, built(NOW, [page('/p/7', '.a', '.b')]))).toEqual({ fresh: [], fixed: [], still: 1 });
  });

  it('pairs a fault whose route was renamed by the earlier key that the new report carries', () => {
    const then = asBefore(built(THEN, [page('/p/7', '.a')]));
    expect(counts(then, built(NOW, [page('/p/[id]', '.a')]))).toEqual({ fresh: [], fixed: [], still: 1 });
  });

  it('pairs a renamed route between two reports of today too', () => {
    expect(counts(built(THEN, [page('/p/7', '.a')]), built(NOW, [page('/p/[id]', '.a')]))).toEqual({ fresh: [], fixed: [], still: 1 });
  });

  it('still says new for a fault of another colour pair (control)', () => {
    const then = asBefore(built(THEN, [page('/p/7', '.a')]));
    const other = { ...fault('.z'), details: { ruleId: 'color-contrast', contrast: { ...GREY, fg: '#cccccc' } } };
    const now = built(NOW, [{ route: '/p/7', w: 375, path: '/p/7', raws: [fault('.a'), other] }]);
    expect(counts(then, now)).toEqual({ fresh: ['/p/7 low contrast at .z'], fixed: [], still: 1 });
  });
});
