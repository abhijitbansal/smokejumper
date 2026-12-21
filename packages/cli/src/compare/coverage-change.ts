// The shape of one change of coverage, and the order the changes are told in (D419).
import { COVERAGE_CHANGES_MAX, COVERAGE_NAMES_MAX, type CoverageChange, type CoverageDiff, type CoverageEffect } from '@smokejumper/report';

const EFFECT_ORDER: readonly CoverageEffect[] = ['less', 'softer', 'narrowed', 'more', 'stricter', 'neutral'];

/** The effect of the same change read the other way: from the later run to the earlier one. */
export const REVERSE: Readonly<Record<'less' | 'softer', CoverageEffect>> = { less: 'more', softer: 'stricter' };

export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A change whose names are sorted and cut; `count` is how many there are in all. */
export function changeOf(over: Omit<CoverageChange, 'count' | 'names'>, names: Iterable<string>): CoverageChange {
  const sorted = [...names].sort(byText);
  return { ...over, count: sorted.length, names: sorted.slice(0, COVERAGE_NAMES_MAX) };
}

const nameOf = (c: CoverageChange): string => [c.subject, c.flow ?? '', c.kind, c.names[0] ?? '', c.cause ?? ''].join('\u0000');

/** The changes in the order they are told (by effect, then the biggest, then by name), cut, and how many there are of each effect. */
export function ordered(changes: readonly CoverageChange[]): Pick<CoverageDiff, 'changes' | 'totals'> {
  const sorted = [...changes].sort(
    (a, b) => EFFECT_ORDER.indexOf(a.effect) - EFFECT_ORDER.indexOf(b.effect) || b.count - a.count || byText(nameOf(a), nameOf(b)),
  );
  const totals: CoverageDiff['totals'] = { less: 0, softer: 0, narrowed: 0, more: 0, stricter: 0, neutral: 0 };
  for (const change of sorted) totals[change.effect]++;
  return { changes: sorted.slice(0, COVERAGE_CHANGES_MAX), totals };
}
