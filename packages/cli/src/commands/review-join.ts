/**
 * One fault filed once per page is one finding: the header, the footer, a notice or a product template shows it on every
 * page. A join loses nothing: every page of its members stays named and every detail that says something else stays
 * written, and findings that do not fit in one stay as they were. The result does not depend on the order. Pure.
 */
import type { ReviewFinding } from '@smokejumper/core';
import { detailKey, oneFault, quotedApart } from './review-join-match';
import { MAX_DETAIL, sentence, SEVERITY_RANK } from './review-repeats';

export { namesOneFault } from './review-join-match';

export interface Join {
  /** the finding that stands for the group, as the report holds it */
  into: ReviewFinding;
  /** how many findings it stands for */
  joined: number;
}

/** How many of the other pages the detail of a finding names; `alsoOn` holds them all. */
const MAX_PAGES_SAID = 10;

const inText = (route: string): RegExp => {
  const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // a slash alone is also a separator of words ("Home / Bags"): it is the start page only where it is spoken of as one
  if (route === '/') return /(?:\b(?:on|both)\s+|`)\/(?=$|[.,;:)`]|\s+and\b)/;
  return new RegExp(`(?<![\\w/-])${escaped}(?![\\w-]|/[\\w[:-]|\\.\\w)`);
};

/** `text` names this route, not one that only starts or ends like it (`/a` is not in `/about`, `/a/b` or `/x/a`). */
export function namesRoute(text: string, route: string): boolean {
  // the host of a written address is no part of a route
  return inText(route).test(text.replace(/https?:\/\/[^/\s]+/g, ' '));
}

/** The pages of a list, the first ten by name and the rest by count. */
export function pagesSaid(routes: readonly string[], shown = Math.min(routes.length, MAX_PAGES_SAID)): string {
  const more = routes.length - shown;
  return `${routes.slice(0, shown).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** The routes of the findings beside `route`, each once, in the order they stand. */
export const otherRoutes = (route: string, findings: readonly ReviewFinding[]): string[] => [...new Set(findings.flatMap((f) => [f.route, ...(f.alsoOn ?? [])]))].filter((r) => r !== route);

const byName = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });
/** The order the join works in: by what the findings say, never by where they stood. */
const byContent = (a: ReviewFinding, b: ReviewFinding): number =>
  SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || byName(a.route, b.route) || a.title.localeCompare(b.title) || JSON.stringify(a).localeCompare(JSON.stringify(b));

/**
 * The details beside the first, each once, under the pages that have it. Where the findings are not of one width, the
 * finding of the report has none, so each page seen at one width says so.
 */
function detailsBeside(lead: ReviewFinding, rest: readonly ReviewFinding[], oneWidth: boolean): string {
  const width = (f: ReviewFinding): string => (oneWidth || f.viewport === undefined ? '' : ` at ${f.viewport} px`);
  const said = new Map<string, { routes: string[]; width: string; text: string }>();
  for (const member of [...rest].sort((a, b) => byName(a.route, b.route))) {
    const same = detailKey(member.detail) === detailKey(lead.detail);
    if (same && width(member) === '') continue;
    const text = same ? 'the same.' : sentence(member.detail);
    const key = `${width(member)}\n${same ? '' : detailKey(member.detail)}`;
    const entry = said.get(key);
    if (entry === undefined) said.set(key, { routes: [member.route], width: width(member), text });
    else entry.routes.push(member.route);
  }
  const seen = width(lead) === '' ? '' : ` Seen on ${lead.route}${width(lead)}.`;
  return `${seen}${[...said.values()].map((e) => ` On ${pagesSaid(e.routes)}${e.width}: ${e.text}`).join('')}`;
}

/** The findings of a group as one: the first of the worst rating, with what every member says of the pages and widths. */
function standFor(group: readonly ReviewFinding[], routes: readonly string[]): ReviewFinding {
  const [lead, ...rest] = group as [ReviewFinding, ...ReviewFinding[]];
  const { alsoOn: _own, ...finding } = { ...lead };
  const texts = group.map((f) => `${f.detail}\n${f.evidence}`);
  const named = routes.filter((route) => texts.some((text) => namesRoute(text, route)));
  const pages = [...new Set([...otherRoutes(lead.route, group), ...named])].filter((route) => route !== lead.route).sort(byName);
  const loss = finding.loss ?? group.find((f) => f.loss !== undefined)?.loss;
  const suggestion = finding.suggestion ?? group.find((f) => f.suggestion !== undefined)?.suggestion;
  const oneWidth = group.every((f) => f.viewport === lead.viewport);
  if (!oneWidth) delete finding.viewport;
  const beside = detailsBeside(lead, rest, oneWidth);
  const detail = beside === '' ? finding.detail : `${sentence(finding.detail)}${beside}`;
  return { ...finding, detail, ...(loss === undefined ? {} : { loss }), ...(suggestion === undefined ? {} : { suggestion }), ...(pages.length === 0 ? {} : { alsoOn: pages }) };
}

const unsaidPages = (finding: ReviewFinding): string[] => (finding.alsoOn ?? []).filter((route) => !namesRoute(finding.detail, route));
const counted = (n: number): string => `Also on ${n} more ${n === 1 ? 'page' : 'pages'}.`;

/** The finding with the unsaid pages in its detail, by name or else by count; `undefined` when neither fits. */
function withPagesSaid(finding: ReviewFinding): ReviewFinding | undefined {
  const unsaid = unsaidPages(finding);
  if (unsaid.length === 0) return finding.detail.length <= MAX_DETAIL ? finding : undefined;
  const names = Array.from({ length: Math.min(unsaid.length, MAX_PAGES_SAID) }, (_, i) => `Also on: ${pagesSaid(unsaid, Math.min(unsaid.length, MAX_PAGES_SAID) - i)}.`);
  for (const said of [...names, counted(unsaid.length)]) {
    const detail = `${sentence(finding.detail)} ${said}`;
    if (detail.length <= MAX_DETAIL) return { ...finding, detail };
  }
  return undefined;
}

/** The finding with its own route and doubles taken out of `alsoOn`. */
function tidied(finding: ReviewFinding): ReviewFinding {
  const { alsoOn: _own, ...rest } = { ...finding };
  const pages = otherRoutes(finding.route, [finding]);
  return pages.length === 0 ? rest : { ...rest, alsoOn: pages };
}

/**
 * A finding the reviewer itself wrote with more pages than its detail names. A reader of the detail alone must learn
 * there are more, so where there is no room for that the end of the detail gives way.
 */
function saidInDetail(finding: ReviewFinding): ReviewFinding {
  const said = withPagesSaid(finding);
  if (said !== undefined) return said;
  const count = ` ${counted(unsaidPages(finding).length)}`;
  const kept = finding.detail.slice(0, MAX_DETAIL - count.length - 1);
  return { ...finding, detail: `${kept.slice(0, kept.lastIndexOf(' ') > 0 ? kept.lastIndexOf(' ') : kept.length)}…${count}` };
}

/** A finding that matches two which quote different texts fits neither for sure. */
function unsure(finding: ReviewFinding, all: readonly ReviewFinding[]): boolean {
  const matches = all.filter((other) => oneFault(finding, other));
  return matches.some((a, i) => matches.slice(i + 1).some((b) => quotedApart(a, b)));
}

type Fits = (a: ReviewFinding, b: ReviewFinding) => boolean;

/** Each group added to the first earlier one all of whose members fit all of its own. */
function merged(groups: readonly ReviewFinding[][], fits: Fits): ReviewFinding[][] {
  const out: ReviewFinding[][] = [];
  for (const group of groups) {
    const into = out.find((members) => members.every((member) => group.every((next) => fits(member, next))));
    if (into === undefined) out.push([...group]);
    else into.push(...group);
  }
  return out;
}

/** The groups of findings that all match each other: those of one category first, then across visual and layout. */
function grouped(findings: readonly ReviewFinding[]): ReviewFinding[][] {
  const ordered = [...findings].sort(byContent);
  const alone = new Set(ordered.filter((finding) => unsure(finding, findings)));
  const sure = ordered.filter((finding) => !alone.has(finding)).map((finding) => [finding]);
  const byCategory = merged(sure, (a, b) => a.category === b.category && oneFault(a, b));
  return [...merged(byCategory, oneFault), ...[...alone].map((finding) => [finding])];
}

/** A group as the joined finding of as many members as fit in one detail; the others are tried among themselves. */
function packed(group: readonly ReviewFinding[], routes: readonly string[]): Array<{ finding: ReviewFinding; members: ReviewFinding[] }> {
  const [first, ...rest] = group as [ReviewFinding, ...ReviewFinding[]];
  const members = [first];
  const left: ReviewFinding[] = [];
  let finding = saidInDetail(tidied(first));
  for (const next of rest) {
    const together = withPagesSaid(standFor([...members, next], routes));
    if (together === undefined) left.push(next);
    else {
      members.push(next);
      finding = together;
    }
  }
  return [{ finding, members }, ...(left.length === 0 ? [] : packed(left, routes))];
}

/**
 * The findings with those of one fault on several pages joined, in the order of the first of each, and what was joined.
 * `routes` are the pages of the run: a page a joined detail names is one of its pages.
 */
export function joinAcrossPages(findings: readonly ReviewFinding[], routes: readonly string[]): { findings: ReviewFinding[]; joins: Join[] } {
  const place = new Map(findings.map((finding, i) => [finding, i]));
  const firstPlace = (members: readonly ReviewFinding[]): number => Math.min(...members.map((m) => place.get(m) as number));
  const out = grouped(findings)
    .flatMap((group) => packed(group, routes))
    .sort((a, b) => firstPlace(a.members) - firstPlace(b.members));
  return { findings: out.map((o) => o.finding), joins: out.filter((o) => o.members.length > 1).map((o) => ({ into: o.finding, joined: o.members.length })) };
}
