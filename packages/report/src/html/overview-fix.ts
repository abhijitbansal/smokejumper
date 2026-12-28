/**
 * The Overview's answer to "what do I fix first": the fix list (one item per group of findings that is one fix), and the counts
 * by kind and by route. The lists name no more than the page has room for; the full list is on Findings.
 */
import type { Finding, Report } from '@smokejumper/core';
import { routeCounts } from '../card-counts';
import { CATEGORIES,categoryOf, criticalityOf, isBrowserKey, levelOf, pageKindOf, type Criticality, type Level } from '../classify';
import { escapeHtml as e } from '../escape';
import { elementsOn, moreAlike, moreElementsOn, seenOn, type FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY, titleOf, whatToDo } from './copy';
import { cardDetails } from './copy-a11y';
import { lossOf } from './fix-order';
import { criticalityChip, levelChip, panel } from './parts';
import { countLinks, routeQuery } from './route-counts';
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
 * What the visitor loses first (`fix-order.ts`), then the group that stands on more routes, then severity (what the check
 * measured), then the owner's word for the route (criticality), then the id so the order never moves between two renders.
 */
function byFixOrder(ctx: PageCtx): (a: FindingGroup, b: FindingGroup) => number {
  return (a, b) =>
    lossOf(a) - lossOf(b) ||
    b.routes.length - a.routes.length ||
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    CRITICALITY_RANK[groupCriticality(ctx, a)] - CRITICALITY_RANK[groupCriticality(ctx, b)] ||
    (a.first.id < b.first.id ? -1 : a.first.id > b.first.id ? 1 : 0);
}

/** The URLs of the group's first route only: another route of the group is said by `seenOn`, never as a URL of this one. */
const urlCount = (g: FindingGroup): number =>
  new Set(g.members.filter((m) => m.route === g.first.route).flatMap((m) => (m.urls !== undefined && m.urls.length > 0 ? m.urls : [m.url]))).size;

/** The rule of a finding for its sentence: `details.ruleId`, or the kind of a page finding. A browser key has words of its own. */
export function ruleOf(g: FindingGroup): string | undefined {
  if (isBrowserKey(g.first)) return 'secret-in-page:google-api-key';
  const ruleId = g.first.details?.ruleId;
  return typeof ruleId === 'string' ? ruleId : pageKindOf(g.first);
}

/** The routes a merged card names before it counts the rest. */
const CARD_ROUTES = 3;

/** One card of the fix list: a group, or several that read the same, held as one group over all their routes. */
interface Card {
  group: FindingGroup;
  /** the groups it stands for, the first of which it is titled and linked by */
  groups: FindingGroup[];
}

export const titleFor = (g: FindingGroup): string => titleOf(g.first.source, ruleOf(g), g.first.details?.help);

/**
 * What two cards must share to be one: the title and the whole line of the thing. A page that could not be checked has no thing,
 * and its title says why. Any other card that names nothing stays apart: nothing shows that two of them are the same.
 */
function sameAs(g: FindingGroup): string | null {
  const thing = thingOf(g.first);
  if (thing === null && g.first.source !== 'page') return null;
  return `${titleFor(g)}\u0000${thing?.full ?? ''}`;
}

/**
 * Failed requests of one other host, on one page, with one status or one failure, are one fix: a host that refuses its images
 * would else fill the list by itself. The method is part of what failed, so a GET and a POST stay apart. Null for any other
 * group, for a request to the page's own host (two endpoints of the app are often two faults) and where an address is none.
 */
function sameHost(g: FindingGroup): string | null {
  const { source, request, url } = g.first;
  if (source !== 'failed-requests' || request === undefined || !URL.canParse(request.url) || !URL.canParse(url)) return null;
  const { host } = new URL(request.url);
  if (host === new URL(url).host) return null;
  const said = request.status ?? request.failure ?? '';
  return ['host', titleFor(g), host, request.method, said, ...[...g.routes].sort()].join('\u0000');
}

/**
 * The groups as cards, in their order: a later group that reads like the first of an earlier card, or failed like it, joins
 * that card (D447). Only the first group of a card is compared with, so a card never grows through its later ones.
 */
function cardsOf(sorted: readonly FindingGroup[]): Card[] {
  const cards: Card[] = [];
  const byKey = new Map<string, Card>();
  for (const g of sorted) {
    const keys = [sameAs(g), sameHost(g)].filter((key): key is string => key !== null);
    const card = keys.map((key) => byKey.get(key)).find((found) => found !== undefined);
    if (card === undefined) {
      const own = { group: g, groups: [g] };
      cards.push(own);
      for (const key of keys) byKey.set(key, own);
      continue;
    }
    const into = card.group;
    const severity = SEVERITY_RANK[g.severity] < SEVERITY_RANK[into.severity] ? g.severity : into.severity;
    card.group = { ...into, severity, routes: [...new Set([...into.routes, ...g.routes])], members: [...into.members, ...g.members] };
    card.groups.push(g);
  }
  return cards;
}

/** Where a card is: the route and how many URLs or routes it stands for; a merged card names its routes. */
function whereOf({ group, groups }: Card): string {
  if (groups.length > 1 && group.routes.length > 1) {
    const named = group.routes.slice(0, CARD_ROUTES).map((route) => `<code>${e(route)}</code>`).join(', ');
    const rest = group.routes.length - CARD_ROUTES;
    return rest > 0 ? `${named} ${e(COPY.overview.andMore(rest))}` : named;
  }
  const extent = seenOn(group);
  return `<code>${e(COPY.overview.whereUrls(group.first.route, urlCount(group)))}</code>${extent === null ? '' : ` <span class="muted">${e(extent)}</span>`}`;
}

function fixItem(ctx: PageCtx, card: Card): string {
  const g = card.group;
  const f = g.first;
  const chips = `${levelChip(groupLevel(g))}${criticalityChip(groupCriticality(ctx, g))}`;
  return `<li data-fix="${e(f.id)}"><div class="chips">${chips}</div><h3><a href="#finding-${e(f.id)}">${e(titleFor(g))}</a></h3><p class="where">${named(card)}${whereOf(card)}</p>${standsFor(card)}<p class="todo">${e(whatToDo(f.source, ruleOf(g), cardDetails(g.members, f)))}</p></li>`;
}

/**
 * A card of several groups says how many and links to each, closed: Findings has no filter that would show just these. Where
 * they name different things, as the files of one dead host do, each link says which.
 */
function standsFor({ groups }: Card): string {
  if (groups.length < 2) return '';
  const things = groups.map((g) => thingOf(g.first));
  const differ = new Set(things.map((thing) => thing?.full)).size > 1;
  const items = groups.map((g, i) => {
    const which = differ ? ` ${e(things[i]?.shown ?? '')}` : '';
    return `<li><a href="#finding-${e(g.first.id)}">${e(COPY.overview.problemOn(i + 1))} <code>${e(g.first.route)}</code>${which}</a></li>`;
  });
  return `<details class="also"><summary>${e(COPY.overview.standsFor(groups.length))}</summary><ul>${items.join('')}</ul></details>`;
}

/**
 * The thing and how many more are like it, ahead of the route on its line, so a phone's first screen keeps its first fix (D364).
 * The count of the other elements on the page is the one its card on Findings says; with none, the count the check stored.
 */
function named({ groups }: Card): string {
  const { first: f, members } = groups[0] as FindingGroup;
  const thing = thingOf(f);
  if (thing === null) return '';
  const here = elementsOn(members, f.route);
  const onPage = here.length > 1 ? COPY.findings.moreHere(moreElementsOn(members, f.route), here.every((m) => m.selector !== undefined)) : moreLikeIt(f);
  const alike = moreAlike(members, f.route);
  // cards of one host that failed alike name one address and count the others
  const others = f.source === 'failed-requests' ? new Set(groups.map((g) => thingOf(g.first)?.full)).size - 1 : 0;
  const more = others > 0 ? COPY.overview.moreFromHost(others) : alike > 0 ? COPY.findings.moreAlike(alike) : onPage;
  return `<span data-field="thing">${e(thing.shown)}</span>${more === '' ? '' : ` <span class="muted">${e(more)}</span>`} <span class="muted">·</span> `;
}

/**
 * The list of fixes: the Must fix groups, else the Should fix ones as suggestions, else the all-clear. The groups of `above`
 * stand in the Site-wide group ahead of it, so they are not told twice; they still count for which list this is.
 */
export function fixList(ctx: PageCtx, above: ReadonlySet<FindingGroup> = new Set()): string {
  const live = ctx.groups.filter((g) => g.status !== 'suppressed');
  const must = live.filter((g) => groupLevel(g) === 'must');
  const suggest = live.filter((g) => groupLevel(g) === 'should');
  const suggestions = must.length === 0;
  const all = suggestions ? suggest : must;
  const listed = all.filter((g) => !above.has(g));
  const inOrder = byFixOrder(ctx);
  // a card of several groups stands on their routes together, so the cards are put in order once more
  const cards = cardsOf(listed.sort(inOrder)).sort((a, b) => inOrder(a.group, b.group));
  if (cards.length === 0) return all.length > 0 ? '' : `<div data-part="all-clear"><p>${e(COPY.overview.allClear)}</p></div>`;
  const told = all.length - listed.length;
  const underSite = told > 0 ? `<p class="more">${e(COPY.overview.underSite(told))}</p>` : '';
  const shown = cards.slice(0, THEME.layout.fixesShown);
  // every count on the page is of groups: a card of three counts three
  const groupsOf = (list: readonly Card[]): number => list.reduce((sum, card) => sum + card.groups.length, 0);
  const rest = groupsOf(cards) - groupsOf(shown);
  const more = rest > 0 ? `<p class="more"><a href="#findings?level=${suggestions ? 'should' : 'must'}">${e(COPY.overview.fixRest(rest))}</a></p>` : '';
  const title = suggestions ? COPY.overview.fixTitleSuggestions : COPY.overview.fixTitle;
  const hint = suggestions ? COPY.hint.fixSuggest : COPY.hint.fix;
  const list = `<ol class="fixes">${shown.map((card) => fixItem(ctx, card)).join('')}</ol>${more}${underSite}`;
  return `<div data-part="fix-list"${suggestions ? ' data-list="suggestions"' : ''}>${panel(title, list, { hint, note: COPY.overview.fixCount(groupsOf(shown), groupsOf(cards)) })}</div>`;
}

/** On a failing run, what was found and fails nothing: apart from the fixes, as missing coverage is (D562). */
export function adviceLine(ctx: PageCtx): string {
  const levels = ctx.groups.map(groupLevel);
  const count = (level: Level): number => levels.filter((of) => of === level).length;
  const [should, look] = [count('should'), count('look')];
  if (count('must') === 0 || should + look === 0) return '';
  const link = `<a href="#findings?level=${should > 0 ? 'should' : 'look'}">${e(COPY.overview.adviceLink)}</a>`;
  return `<div data-part="advice"><p>${e(COPY.overview.advice(should, look))} ${link}</p></div>`;
}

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
