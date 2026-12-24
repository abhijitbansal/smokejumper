/**
 * The counts of cards: what the header of the page says, and so what the Routes tab, `summary.md`, the pull request comment, the
 * table of earlier runs and `history` say too. A view that counted anything else would give one run two numbers.
 */
import type { Report } from '@smokejumper/core';
import { levelOf } from './classify';
import { groupFindings, type FindingGroup } from './groups';
import { shownReport } from './html/shown';

/** The Must fix and Should fix of a report as its page counts them. */
export function cardCounts(report: Report): { must: number; should: number } {
  const levels = groupFindings(shownReport(report).findings).map(levelOf);
  return { must: levels.filter((l) => l === 'must').length, should: levels.filter((l) => l === 'should').length };
}

export interface RouteCount {
  must: number;
  should: number;
  look: number;
}

/** The cards of each route, in the order of the cards: a card counts once on each route that has a finding of it that is not ignored, at the card's level. */
export function routeCounts(groups: readonly FindingGroup[]): Map<string, RouteCount> {
  const counts = new Map<string, RouteCount>();
  for (const group of groups) {
    const level = levelOf(group);
    if (level === 'ignored') continue;
    for (const route of new Set(group.members.filter((m) => m.status !== 'suppressed').map((m) => m.route))) {
      const count = counts.get(route) ?? { must: 0, should: 0, look: 0 };
      count[level]++;
      counts.set(route, count);
    }
  }
  return counts;
}
