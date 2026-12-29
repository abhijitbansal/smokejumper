/** The counts of the Overview: the problems by kind and by route. They count and never list. */
import { routeCounts } from '../card-counts';
import { CATEGORIES, categoryOf, criticalityOf, levelOf } from '../classify';
import { escapeHtml as e } from '../escape';
import type { FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { CRITICALITY_RANK } from './fix-cards';
import { criticalityChip, levelChip, panel } from './parts';
import { countLinks, routeQuery } from './route-counts';

/** The routes the by-route table lists; the rest are on the Routes tab. */
export const OVERVIEW_ROUTES = 12;

const LEVEL_COLUMNS = ['must', 'should', 'look'] as const;

/**
 * One row per category that has a problem: a count for each level that has one anywhere, a link to the category's findings.
 * A problem is a group, counted once at the group's level as the header counts it, so a column adds up to the header's number.
 */
function kindRows(groups: readonly FindingGroup[]): string {
  const live = groups.filter((g) => levelOf(g) !== 'ignored');
  const present = LEVEL_COLUMNS.filter((level) => live.some((g) => levelOf(g) === level));
  const rows = CATEGORIES.map((category) => {
    const ofCategory = live.filter((g) => categoryOf(g.first) === category);
    if (ofCategory.length === 0) return '';
    const cells = present.map((level) => {
      const n = ofCategory.filter((g) => levelOf(g) === level).length;
      return `<td>${n === 0 ? '' : n}</td>`;
    });
    return `<tr data-category="${category}"><th scope="row"><a href="#findings?cat=${category}">${e(COPY.category[category])}</a></th>${cells.join('')}</tr>`;
  }).join('');
  const heads = present.map((level) => `<th scope="col">${levelChip(level)}</th>`).join('');
  const table = `<table class="kinds"><thead><tr><th scope="col">${e(COPY.overview.kindHead)}</th>${heads}</tr></thead><tbody>${rows}</tbody></table>`;
  return `<div data-part="by-kind">${panel(COPY.overview.kindTitle, table, { hint: COPY.hint.kind })}</div>`;
}

/**
 * The routes with the most problems, most first, a more critical route before a less critical one on a tie. A problem counts
 * once on each route that has a finding of it that is not ignored, at the level its card has on Findings (`routeCounts`).
 */
function routeTable(ctx: PageCtx): string {
  const listed = [...routeCounts(ctx.groups).entries()]
    .map(([route, c], index) => ({ route, c, index, total: c.must + c.should + c.look, criticality: criticalityOf(route, ctx.extras.specs) }))
    .sort((a, b) => b.total - a.total || CRITICALITY_RANK[a.criticality] - CRITICALITY_RANK[b.criticality] || a.index - b.index)
    .slice(0, OVERVIEW_ROUTES);
  const rows = listed
    .map(
      ({ route, c, criticality }) =>
        `<tr><th scope="row"><a href="#findings?route=${routeQuery(route)}"><code>${e(route)}</code></a>${criticalityChip(criticality)}</th><td>${countLinks(route, c)}</td></tr>`,
    )
    .join('');
  return `<div data-part="by-route">${panel(COPY.overview.routeTitle, `<table class="routes-count"><tbody>${rows}</tbody></table>`, { hint: COPY.hint.route })}</div>`;
}

/** The counts by kind and by route; empty when no finding is left to count. */
export function kindTable(ctx: PageCtx): string {
  if (ctx.report.findings.every((f) => f.status === 'suppressed')) return '';
  return `${kindRows(ctx.groups)}${routeTable(ctx)}`;
}
