/** The counts of a route as links to those findings of that route: the same on the Routes tab and in the table of the Overview. */
import type { RouteCount } from '../card-counts';
import { escapeHtml as e } from '../escape';
import { COPY } from './copy';

/** A route as the value of a filter link. Half of a surrogate pair (a hand-edited report) cannot be encoded, so U+FFFD stands for it. */
export const routeQuery = (route: string): string => encodeURIComponent(route.replace(/\p{Surrogate}/gu, '\ufffd'));

/** Only the levels that are not zero, each a link that opens Findings with the route and the level as its filters; or `none`. */
export function countLinks(route: string, { must, should, look }: RouteCount): string {
  const parts: Array<[level: keyof RouteCount, n: number, words: string]> = [
    ['must', must, COPY.routes.items(must, 0, 0)],
    ['should', should, COPY.routes.items(0, should, 0)],
    ['look', look, COPY.routes.items(0, 0, look)],
  ];
  const links = parts.filter(([, n]) => n > 0).map(([level, , words]) => `<a href="#findings?route=${e(routeQuery(route))}&amp;level=${level}">${e(words)}</a>`);
  return links.join(', ') || e(COPY.routes.items(0, 0, 0));
}
