/**
 * The Overview's answer to "what do I fix first": the fix list (one item per group of findings that is one fix), and the counts
 * by kind and by route. The lists name no more than the page has room for; the full list is on Findings.
 */
import type { Finding, Report } from '@smokejumper/core';
import { CATEGORIES, categoryOf, criticalityOf, levelOf, pageKindOf, type Criticality, type Level } from '../classify';
import { escapeHtml as e } from '../escape';
import { seenOn, type FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY, titleOf, whatToDo } from './copy';
import { criticalityChip, levelChip, panel } from './parts';
import { THEME } from './theme';
import { moreLikeIt, thingOf } from './thing';

/** The routes the by-route table lists; the rest are on the Routes tab. */
export const OVERVIEW_ROUTES = 12;

const CRITICALITY_RANK: Record<Criticality, number> = { high: 0, normal: 1, low: 2 };
const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3, info: 4 } as const;

/** The level of a group: its status and gating as `levelOf` reads them, and the best severity of its members. */
function groupLevel(g: FindingGroup): Level {
  return levelOf({ gating: g.gating, severity: g.severity, status: g.status });
}

/** The criticality of the group's most critical route: high before normal before low. */
function groupCriticality(ctx: PageCtx, g: FindingGroup): Criticality {
  return g.routes.map((route) => criticalityOf(route, ctx.extras.specs)).sort((a, b) => CRITICALITY_RANK[a] - CRITICALITY_RANK[b])[0] ?? 'normal';
}

/**
 * Severity first (it is what the check measured), then the owner's word for the route (criticality), then the group that stands
 * on more routes, then the id so the order never moves between two renders (D336).
 */
function byFixOrder(ctx: PageCtx, a: FindingGroup, b: FindingGroup): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    CRITICALITY_RANK[groupCriticality(ctx, a)] - CRITICALITY_RANK[groupCriticality(ctx, b)] ||
    b.routes.length - a.routes.length ||
    (a.first.id < b.first.id ? -1 : a.first.id > b.first.id ? 1 : 0)
  );
}

/** The URLs of the group's first route only: another route of the group is said by `seenOn`, never as a URL of this one. */
const urlCount = (g: FindingGroup): number =>
  new Set(g.members.filter((m) => m.route === g.first.route).flatMap((m) => (m.urls !== undefined && m.urls.length > 0 ? m.urls : [m.url]))).size;

/** The rule of a finding for its sentence: `details.ruleId`, or the kind of a page finding. */
export function ruleOf(g: FindingGroup): string | undefined {
  const ruleId = g.first.details?.ruleId;
  return typeof ruleId === 'string' ? ruleId : pageKindOf(g.first);
}

function fixItem(ctx: PageCtx, g: FindingGroup): string {
  const f = g.first;
  const rule = ruleOf(g);
  const where = COPY.overview.whereUrls(f.route, urlCount(g));
  const extent = seenOn(g);
  const chips = `${levelChip(groupLevel(g))}${criticalityChip(groupCriticality(ctx, g))}`;
  return `<li data-fix="${e(f.id)}"><div class="chips">${chips}</div><h3><a href="#finding-${e(f.id)}">${e(titleOf(f.source, rule, f.details?.help))}</a></h3><p class="where">${named(f)}<code>${e(where)}</code>${extent === null ? '' : ` <span class="muted">${e(extent)}</span>`}</p><p class="todo">${e(whatToDo(f.source, rule))}</p></li>`;
}

/** The thing and how many more are like it, ahead of the route on its line, so a phone's first screen keeps its first fix (D364). */
function named(f: Finding): string {
  const thing = thingOf(f);
  if (thing === null) return '';
  const more = moreLikeIt(f);
  return `<span data-field="thing">${e(thing.shown)}</span>${more === '' ? '' : ` <span class="muted">${e(more)}</span>`} <span class="muted">·</span> `;
}

/** The list of fixes: the Must fix groups, else the Should fix ones as suggestions, else the all-clear. */
export function fixList(ctx: PageCtx): string {
  const live = ctx.groups.filter((g) => g.status !== 'suppressed');
  const must = live.filter((g) => groupLevel(g) === 'must');
  const suggest = live.filter((g) => groupLevel(g) === 'should');
  const suggestions = must.length === 0;
  const groups = (suggestions ? suggest : must).sort((a, b) => byFixOrder(ctx, a, b));
  if (groups.length === 0) return `<div data-part="all-clear"><p>${e(COPY.overview.allClear)}</p></div>`;
  const shown = groups.slice(0, THEME.layout.fixesShown);
  const rest = groups.length - shown.length;
  const more = rest > 0 ? `<p class="more"><a href="#findings?level=${suggestions ? 'should' : 'must'}">${e(COPY.overview.fixRest(rest))}</a></p>` : '';
  const title = suggestions ? COPY.overview.fixTitleSuggestions : COPY.overview.fixTitle;
  const hint = suggestions ? COPY.hint.fixSuggest : COPY.hint.fix;
  const list = `<ol class="fixes">${shown.map((g) => fixItem(ctx, g)).join('')}</ol>${more}`;
  return `<div data-part="fix-list"${suggestions ? ' data-list="suggestions"' : ''}>${panel(title, list, { hint })}</div>`;
}

const LEVEL_COLUMNS = ['must', 'should', 'look'] as const;

/** One row per category that has a finding: a count for each level that has one anywhere, a link to the category's findings. */
function kindRows(report: Report): string {
  const live = report.findings.filter((f) => f.status !== 'suppressed');
  const present = LEVEL_COLUMNS.filter((level) => live.some((f) => levelOf(f) === level));
  const rows = CATEGORIES.map((category) => {
    const ofCategory = live.filter((f) => categoryOf(f) === category);
    if (ofCategory.length === 0) return '';
    const cells = present.map((level) => {
      const n = ofCategory.filter((f) => levelOf(f) === level).length;
      return `<td>${n === 0 ? '' : n}</td>`;
    });
    return `<tr data-category="${category}"><th scope="row"><a href="#findings?cat=${category}">${e(COPY.category[category])}</a></th>${cells.join('')}</tr>`;
  }).join('');
  const heads = present.map((level) => `<th scope="col">${levelChip(level)}</th>`).join('');
  const table = `<table class="kinds"><thead><tr><th scope="col">${e(COPY.overview.kindHead)}</th>${heads}</tr></thead><tbody>${rows}</tbody></table>`;
  return `<div data-part="by-kind">${panel(COPY.overview.kindTitle, table, { hint: COPY.hint.kind })}</div>`;
}


/** A route as the value of a filter link. Half of a surrogate pair (a hand-edited report) cannot be encoded, so U+FFFD stands for it. */
export const routeQuery = (route: string): string =>encodeURIComponent(route.replace(/\p{Surrogate}/gu, '\ufffd'));

/** The routes with the most unsuppressed findings, most first, a more critical route before a less critical one on a tie. */
function routeTable(ctx: PageCtx): string {
  const counts = new Map<string, { must: number; should: number; look: number; total: number }>();
  for (const f of ctx.report.findings) {
    const level = levelOf(f);
    if (level === 'ignored') continue;
    const entry = counts.get(f.route) ?? { must: 0, should: 0, look: 0, total: 0 };
    entry[level]++;
    entry.total++;
    counts.set(f.route, entry);
  }
  const listed = [...counts.entries()]
    .map(([route, c], index) => ({ route, c, index, criticality: criticalityOf(route, ctx.extras.specs) }))
    .sort((a, b) => b.c.total - a.c.total || CRITICALITY_RANK[a.criticality] - CRITICALITY_RANK[b.criticality] || a.index - b.index)
    .slice(0, OVERVIEW_ROUTES);
  const rows = listed
    .map(
      ({ route, c, criticality }) =>
        `<tr><th scope="row"><a href="#findings?route=${routeQuery(route)}"><code>${e(route)}</code></a>${criticalityChip(criticality)}</th><td>${e(COPY.routes.items(c.must, c.should, c.look))}</td></tr>`,
    )
    .join('');
  return `<div data-part="by-route">${panel(COPY.overview.routeTitle, `<table class="routes-count"><tbody>${rows}</tbody></table>`, { hint: COPY.hint.route })}</div>`;
}

/** The counts by kind and by route; empty when no finding is left to count. */
export function kindTable(ctx: PageCtx): string {
  if (ctx.report.findings.every((f) => f.status === 'suppressed')) return '';
  return `${kindRows(ctx.report)}${routeTable(ctx)}`;
}
