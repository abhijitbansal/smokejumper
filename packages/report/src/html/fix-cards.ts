/**
 * The cards of the fix list: groups of findings that are one fix, in the order of what the visitor loses. The page, `summary.md`
 * and the terminal read the same cards, so a run has one order.
 */
import { isBrowserKey, criticalityOf, levelOf, pageKindOf, type Criticality, type Level } from '../classify';
import type { FindingGroup } from '../groups';
import type { ReportExtras } from './extras';
import { titleOf } from './copy';
import { lossOf } from './fix-order';
import { thingOf } from './thing';

/** What the order reads beside the groups: the owner's word for each route. */
export interface CardCtx {
  extras: Pick<ReportExtras, 'specs'>;
}

export const CRITICALITY_RANK: Record<Criticality, number> = { high: 0, normal: 1, low: 2 };
export const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3, info: 4 } as const;

/** The level of a group: its status and gating as `levelOf` reads them, and the best severity of its members. */
export function groupLevel(g: FindingGroup): Level {
  return levelOf({ gating: g.gating, severity: g.severity, status: g.status });
}

/** The criticality of the group's most critical route: high before normal before low. */
export function groupCriticality(ctx: CardCtx, g: FindingGroup): Criticality {
  return g.routes.map((route) => criticalityOf(route, ctx.extras.specs)).sort((a, b) => CRITICALITY_RANK[a] - CRITICALITY_RANK[b])[0] ?? 'normal';
}

/**
 * What the visitor loses first (`fix-order.ts`), then the group that stands on more routes, then severity (what the check
 * measured), then the owner's word for the route (criticality), then the id so the order never moves between two renders.
 */
export function byFixOrder(ctx: CardCtx): (a: FindingGroup, b: FindingGroup) => number {
  return (a, b) =>
    lossOf(a) - lossOf(b) ||
    b.routes.length - a.routes.length ||
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    CRITICALITY_RANK[groupCriticality(ctx, a)] - CRITICALITY_RANK[groupCriticality(ctx, b)] ||
    (a.first.id < b.first.id ? -1 : a.first.id > b.first.id ? 1 : 0);
}

/** The rule of a finding for its sentence: `details.ruleId`, or the kind of a page finding. A browser key has words of its own. */
export function ruleOf(g: FindingGroup): string | undefined {
  if (isBrowserKey(g.first)) return 'secret-in-page:google-api-key';
  const ruleId = g.first.details?.ruleId;
  return typeof ruleId === 'string' ? ruleId : pageKindOf(g.first);
}

/** One card of the fix list: a group, or several that read the same, held as one group over all their routes. */
export interface Card {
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
 * Boxes of one kind that push the page to the same width are most often one style: a note and a warning that share a side margin.
 * Null for any other group, and where the finding does not say what the box is or where it ends.
 */
function sameEdge(g: FindingGroup): string | null {
  const { kind, tag, viewportWidth, rightEdge } = g.first.details ?? {};
  if (g.first.source !== 'overflow' || kind !== 'page-scroll' || typeof tag !== 'string' || typeof viewportWidth !== 'number' || typeof rightEdge !== 'number') return null;
  return ['edge', tag, viewportWidth, rightEdge].join('\u0000');
}

/**
 * The groups as cards, in their order: a later group that reads like the first of an earlier card, failed like it or ends at the
 * same edge, joins that card (D447). What fails the run and what does not never share a card: it is named by its first group, and
 * a failure behind advice would be gone from the list. Only the first group of a card is compared with, so a card never grows through its later ones.
 */
export function cardsOf(sorted: readonly FindingGroup[]): Card[] {
  const cards: Card[] = [];
  const byKey = new Map<string, Card>();
  for (const g of sorted) {
    const keys = [sameAs(g), sameHost(g), sameEdge(g)].filter((key) => key !== null).map((key) => `${g.gating}\u0000${key}`);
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
