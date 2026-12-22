/**
 * The numbers of the coverage of an AI review, counted one way for the Markdown line, the Overview and the Review tab (F8 of the 0.3
 * review). No import from `html/`: `review-line.ts` is used by the Markdown summary.
 */
import type { Report } from '@smokejumper/core';

export type Coverage = NonNullable<NonNullable<Report['review']>['coverage']>;

export interface CoverageFacts {
  /** The routes of the pack. */
  offeredRoutes: number;
  /** The distinct URLs of the pack (a URL held under two routes counts once). */
  offeredUrls: number;
  /** The reviewer's own list, counted over the routes of the pack only, so "N of M" never has N above M; null when the reviewer gave no list. */
  reviewedRoutes: number | null;
  /** The distinct URLs of those routes the reviewer names (a route with no URL stands for itself); null with no list. */
  reviewedUrls: number | null;
  /** The routes of the pack that the reviewer's list does not name; empty with no list. */
  unreported: string[];
}

/** The reviewer's list is its own word: a hand-edited report or one from another writer may name a route the pack never held, and it is not counted. */
export function coverageFacts(coverage: Coverage): CoverageFacts {
  const offeredRoutes = coverage.offered.map((o) => o.route);
  const offered = new Set(offeredRoutes);
  const offeredUrls = new Set(coverage.offered.flatMap((o) => o.urls)).size;
  if (coverage.reviewed === undefined) return { offeredRoutes: coverage.offered.length, offeredUrls, reviewedRoutes: null, reviewedUrls: null, unreported: [] };
  const inPack = coverage.reviewed.filter((r) => offered.has(r.route));
  const routes = new Set(inPack.map((r) => r.route));
  return {
    offeredRoutes: coverage.offered.length,
    offeredUrls,
    reviewedRoutes: routes.size,
    reviewedUrls: new Set(inPack.map((r) => r.url ?? r.route)).size,
    unreported: offeredRoutes.filter((route) => !routes.has(route)),
  };
}
