/**
 * Coverage comparisons (D419) in the shape of `CoverageDiff` (`packages/report/src/html/extras.ts`). The data is built by the CLI;
 * these fixtures stand in for it. `totals` is counted from the changes unless a test gives it, as a cut list does.
 */
import type { CoverageChange, CoverageDiff, CoverageEffect, CoverageKind } from '../src/html/extras';

export const change = (kind: CoverageKind, effect: CoverageEffect, over: Partial<CoverageChange> = {}): CoverageChange => ({
  effect, kind, subject: '', count: 1, names: [], ...over,
});

const countOf = (changes: readonly CoverageChange[], effect: CoverageEffect): number => changes.filter((c) => c.effect === effect).length;

export function coverageOf(changes: CoverageChange[], over: Partial<CoverageDiff> = {}): CoverageDiff {
  return {
    changes,
    totals: {
      less: countOf(changes, 'less'), softer: countOf(changes, 'softer'), narrowed: countOf(changes, 'narrowed'),
      more: countOf(changes, 'more'), stricter: countOf(changes, 'stricter'), neutral: countOf(changes, 'neutral'),
    },
    comparable: true,
    specsRecorded: { then: true, now: true },
    specs: [],
    specsTotal: 0,
    softened: { rows: [], total: 0 },
    ignoredNow: { rows: [], total: 0 },
    ...over,
  };
}

/** The three changes of the design's example sentence. */
export const EXAMPLE: CoverageChange[] = [
  change('route', 'less', { count: 3, names: ['/a', '/b', '/c'], cause: 'exclude' }),
  change('step', 'less', { subject: 'cart', route: '/cart', flow: 'checkout', count: 2, names: ['Click Buy', 'Pay'] }),
  change('budget', 'softer', { subject: 'cart', route: '/cart', names: ['lcpMs'], then: '2500' }),
];
