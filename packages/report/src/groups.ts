import { boxShape, type Finding, type Severity } from '@smokejumper/core';
import { levelOf } from './classify';
import { componentOf, shapeOf } from './component';

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/**
 * The findings that share one `groupKey`: one fix, shown as one row. The report keeps every finding;
 * only the readable formats merge them.
 */
export interface FindingGroup {
  /** The member that stands for the row: the first in report order (gating first, then severity). */
  first: Finding;
  members: Finding[];
  /** Distinct routes, in report order. */
  routes: string[];
  gating: boolean;
  /** `new` when any member is new, else `baseline` when any is, else `suppressed`. */
  status: Finding['status'];
  severity: Severity;
  viewports: number[];
}

function statusOf(members: readonly Finding[]): Finding['status'] {
  if (members.some((m) => m.status === 'new')) return 'new';
  return members.some((m) => m.status === 'baseline') ? 'baseline' : 'suppressed';
}

const listInto = <K>(map: Map<K, Finding[]>, key: K, findings: readonly Finding[]): void => {
  const list = map.get(key);
  if (list) list.push(...findings);
  else map.set(key, [...findings]);
};

function groupOf(members: Finding[]): FindingGroup {
  const first = members[0] as Finding;
  return {
    first,
    members,
    routes: [...new Set(members.map((m) => m.route))],
    gating: members.some((m) => m.gating),
    status: statusOf(members),
    severity: members.reduce<Severity>((best, m) => (SEVERITY_RANK[m.severity] < SEVERITY_RANK[best] ? m.severity : best), first.severity),
    viewports: [...new Set(members.flatMap((m) => m.viewports))].sort((a, b) => a - b),
  };
}

/** The findings of each `groupKey`; a finding without one (a report written before it existed) is a list of its own. */
function keyed(findings: readonly Finding[]): Map<string, Finding[]> {
  const byKey = new Map<string, Finding[]>();
  findings.forEach((f, index) => listInto(byKey, f.groupKey ?? `none:${index}`, [f]));
  return byKey;
}

/** One group for each `groupKey`, for a view that counts occurrences and not fixes, as the Network tab counts calls. */
export function groupByKey(findings: readonly Finding[]): FindingGroup[] {
  return [...keyed(findings).values()].map(groupOf);
}

/** The groups of one component (D472) joined: one fix, whatever the ids of its instances. */
function joinComponents(findings: readonly Finding[]): FindingGroup[] {
  const byCause = new Map<string, Finding[]>();
  for (const [key, members] of keyed(findings)) {
    const component = componentOf(members[0] as Finding);
    listInto(byCause, component === null ? key : `${statusOf(members)} ${component}`, members);
  }
  return [...byCause.values()].map(groupOf);
}

/** The colour pair of a contrast finding as one word, or null when it holds none. */
function colourPair(f: Finding): string | null {
  const { fg, bg } = (f.details?.contrast ?? {}) as { fg?: unknown; bg?: unknown };
  return f.details?.ruleId === 'color-contrast' && typeof fg === 'string' && typeof bg === 'string' ? `${fg} on ${bg}` : null;
}

/** The accessibility rules about the structure of a page: one change to the page mends them, whatever the elements. */
const STRUCTURE_RULES: ReadonlySet<string> = new Set([
  'region', 'heading-order', 'page-has-heading-one', 'landmark-one-main', 'landmark-unique', 'landmark-no-duplicate-banner',
  'landmark-no-duplicate-contentinfo', 'landmark-no-duplicate-main', 'landmark-banner-is-top-level',
  'landmark-complementary-is-top-level', 'landmark-contentinfo-is-top-level', 'landmark-main-is-top-level',
]);

/** What a group of one rule must have in common with the first group of a card to join it. */
interface Joining {
  key: string;
  /** whether the two must also hold a finding on one page; a colour pair is one cause on any page */
  onOnePage: boolean;
}

/**
 * Null for a group that only its `groupKey` and its component join. Accessibility findings join by rule and element shape (the
 * shape does not matter for a rule about the page's structure, and contrast joins by its colour pair), speed tips, which never
 * fail a run, by rule. A layout finding names the element that covers or spills, which is its own fault, so it joins none. The
 * status and the level are in every key, so no card hides a problem under another's level and an ignored or a known one is not
 * listed as a new one. Where the shape cannot be told, two cards (D472): a card that joins two faults can be ignored as one.
 */
function joiningOf(g: FindingGroup): Joining | null {
  const { source, details } = g.first;
  const rule = details?.ruleId;
  if (typeof rule !== 'string' || !(source === 'a11y' || (source === 'perf' && !g.gating))) return null;
  const same = [g.status, levelOf(g), source, rule];
  const pair = source === 'a11y' ? colourPair(g.first) : null;
  if (pair !== null) return { key: JSON.stringify([...same, pair]), onOnePage: false };
  if (source === 'perf' || STRUCTURE_RULES.has(rule)) return { key: JSON.stringify(same), onOnePage: true };
  const shape = shapeOf(g.first);
  return shape === null ? null : { key: JSON.stringify([...same, shape]), onOnePage: true };
}

/** The pages on which a group holds a finding of its own status. */
const pagesOf = (g: FindingGroup): string[] => g.members.filter((m) => m.status === g.status).map((m) => m.route);

/**
 * Each group joins the first card of its key whose first group shares a page with it, else it opens a card. It is compared with
 * that first group only, so no card grows from page to page through its later groups.
 */
function joinCards(groups: readonly FindingGroup[]): FindingGroup[] {
  const cards: { pages: ReadonlySet<string>; members: Finding[] }[] = [];
  const byKey = new Map<string, typeof cards>();
  for (const g of groups) {
    const joining = joiningOf(g);
    const into = joining === null ? undefined : byKey.get(joining.key)?.find((card) => !joining.onOnePage || pagesOf(g).some((page) => card.pages.has(page)));
    if (into !== undefined) {
      into.members.push(...g.members);
      continue;
    }
    const card = { pages: new Set(pagesOf(g)), members: [...g.members] };
    cards.push(card);
    if (joining !== null) byKey.set(joining.key, [...(byKey.get(joining.key) ?? []), card]);
  }
  return cards.map((card) => groupOf(card.members));
}

/** As many dead links of the same pages as are one card: fewer are read faster as rows of their own. */
const MANY_DEAD_LINKS = 5;

/** What dead links have in common when one look at their page finds them all: how they failed and the pages that hold them. */
function deadLinkKey(g: FindingGroup): string | null {
  return g.first.source === 'broken-links' ? JSON.stringify([g.status, levelOf(g), g.first.details?.['status'] ?? null, [...g.routes].sort()]) : null;
}

/** Many dead links of the same pages as one card, in the place of the first (D528); a few stay apart. */
function joinDeadLinks(groups: readonly FindingGroup[]): FindingGroup[] {
  const byKey = new Map<string, FindingGroup[]>();
  for (const g of groups) {
    const key = deadLinkKey(g);
    if (key !== null) byKey.set(key, [...(byKey.get(key) ?? []), g]);
  }
  return groups.flatMap((g) => {
    const alike = byKey.get(deadLinkKey(g) ?? '') ?? [];
    if (alike.length < MANY_DEAD_LINKS) return [g];
    return alike[0] === g ? [groupOf(alike.flatMap((one) => one.members))] : [];
  });
}

/**
 * The cards of the readable formats, in the order each first appears: the findings of one `groupKey`, then the groups of one
 * component (D472), then those of one rule on one page whose elements are built alike (and of one contrast colour pair), and many dead links of the
 * same pages.
 * `report.json` keeps every finding and every `groupKey`; every count of the readable formats is of these cards.
 */
export function groupFindings(findings: readonly Finding[]): FindingGroup[] {
  return joinDeadLinks(joinCards(joinComponents(findings)));
}

/** The members of a card with the first of each `groupKey` ahead of the others: the order in which their proof is worth showing. */
export function proofOrder(members: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  const [first, rest]: [Finding[], Finding[]] = [[], []];
  for (const m of members) {
    const key = m.groupKey ?? m.id;
    (seen.has(key) ? rest : first).push(m);
    seen.add(key);
  }
  return [...first, ...rest];
}

/** The members on `route`, one for each element they name; a finding that names no element stands for itself. */
export function elementsOn(members: readonly Finding[], route: string): Finding[] {
  const byElement = new Map<string, Finding>();
  for (const m of members) {
    const element = m.selector ?? m.id;
    if (m.route === route && !byElement.has(element)) byElement.set(element, m);
  }
  return [...byElement.values()];
}

/** The element of a finding and those of its kind that its check counted with it (`details.sameKind`). */
function standsFor(m: Finding): number {
  const more = m.details?.['sameKind'];
  return typeof more === 'number' && Number.isInteger(more) && more > 0 ? 1 + more : 1;
}

const sum = (values: Iterable<number>): number => [...values].reduce((total, n) => total + n, 0);

/**
 * How many elements findings name, each counted by `of`. A box on several pages is one, at whatever place among its siblings
 * each page has it (`boxShape`); selectors of one page that differ by their place only are boxes of their own.
 */
function countBoxes(members: readonly Finding[], of: (m: Finding) => number): number {
  const boxes = new Map<string, Map<string, Map<string, number>>>();
  for (const m of members) {
    const element = m.selector ?? m.id;
    const shape = boxShape(element);
    const pages = boxes.get(shape) ?? new Map<string, Map<string, number>>();
    const onPage = pages.get(m.route) ?? new Map<string, number>();
    boxes.set(shape, pages.set(m.route, onPage.set(element, Math.max(onPage.get(element) ?? 0, of(m)))));
  }
  return sum([...boxes.values()].map((pages) => Math.max(...[...pages.values()].map((onPage) => sum(onPage.values())))));
}

/** How many elements the page of `route` holds beyond the one shown. Those a sideways scroll counted as alike count too. */
export function moreElementsOn(members: readonly Finding[], route: string): number {
  const here = elementsOn(members, route);
  return here[0]?.source === 'overflow' ? countBoxes(here, standsFor) - 1 : here.length - 1;
}

/**
 * A sideways scroll joins elements by their edges (D457), so its row can name several: how many elements it holds beyond
 * the one shown, when some are not on the page of `route` (with no route: whenever it names more than one). Else 0.
 */
export function moreAlike(members: readonly Finding[], route?: string): number {
  if (members[0]?.source !== 'overflow' || members[0].details?.['kind'] !== 'page-scroll') return 0;
  const named = countBoxes(members, () => 1);
  const shown = route === undefined ? 1 : elementsOn(members, route).length;
  return named > shown ? countBoxes(members, standsFor) - 1 : 0;
}

/** `seen on N routes` for a row that more than one route shows, else null. */
export function seenOn(group: FindingGroup): string | null {
  return group.routes.length > 1 ? `seen on ${group.routes.length} routes` : null;
}
