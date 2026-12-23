import { boxShape, type Finding, type Severity } from '@smokejumper/core';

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

/** An opening tag as `details.html` holds it, attribute by attribute, so that a cut one gives what is whole in it. */
const OPENING_TAG = /^<([a-z][a-z0-9-]*)(?=[\s/>])/i;
const ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;

/** The attributes of the opening tag of `html` that are written whole, with the tag; null when it starts with no tag. */
function openingTag(html: string): { tag: string; attributes: Map<string, string> } | null {
  const tag = OPENING_TAG.exec(html);
  if (tag === null) return null;
  const attributes = new Map<string, string>();
  ATTRIBUTE.lastIndex = tag[0].length;
  for (let m = ATTRIBUTE.exec(html); m !== null; m = ATTRIBUTE.exec(html)) attributes.set((m[1] as string).toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
  return { tag: (tag[1] as string).toLowerCase(), attributes };
}

/**
 * How the element of an accessibility finding is built: its tag, type, role and classes, or with no class its name. Every
 * instance of one component has these in common, whatever its id and its values. Null when they do not tell one component:
 * no class and no name, a cut before them, another check, or colour contrast, whose cause is its colours.
 */
function componentOf(f: Finding): string | null {
  const { ruleId, html } = f.details ?? {};
  if (f.source !== 'a11y' || typeof ruleId !== 'string' || ruleId === 'color-contrast' || typeof html !== 'string') return null;
  const read = openingTag(html);
  if (read === null) return null;
  const { tag, attributes } = read;
  // a long number names an instance (`item-1041`); a short one names a style (`col-4`)
  const classes = (attributes.get('class') ?? '').split(/\s+/).filter(Boolean).map((name) => name.replace(/\d{3,}/g, '*')).sort();
  const name = attributes.get('name')?.replace(/\d+/g, '*') ?? '';
  if (classes.length === 0 && name === '') return null;
  return JSON.stringify([ruleId, tag, attributes.get('type') ?? '', attributes.get('role') ?? '', classes.length > 0 ? classes : name]);
}

const listInto = <K>(map: Map<K, Finding[]>, key: K, findings: readonly Finding[]): void => {
  const list = map.get(key);
  if (list) list.push(...findings);
  else map.set(key, [...findings]);
};

/**
 * Groups findings by `groupKey`, in the order each group first appears, then joins the accessibility groups of one rule and
 * one component (D472): one fix, whatever the ids of its instances. Only groups of one status are joined, so that an ignored
 * or a known one is not listed as a new one. A finding without a `groupKey` (a report written before it existed) is a group
 * of its own.
 */
export function groupFindings(findings: readonly Finding[]): FindingGroup[] {
  const byKey = new Map<string, Finding[]>();
  findings.forEach((f, index) => listInto(byKey, f.groupKey ?? `none:${index}`, [f]));
  const byCause = new Map<string, Finding[]>();
  for (const [key, members] of byKey) {
    const component = componentOf(members[0] as Finding);
    listInto(byCause, component === null ? key : `${statusOf(members)} ${component}`, members);
  }
  return [...byCause.values()].map((members): FindingGroup => {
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
  });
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
