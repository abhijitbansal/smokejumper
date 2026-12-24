/**
 * One fault filed once per page is one finding: the header, the footer, a notice or a product template shows it on every
 * page. A wrong join hides a fault, so a join asks for the same category and the same element or title, and every finding
 * of a group must match every other. In doubt both stay. Pure.
 */
import type { ReviewFinding } from '@smokejumper/core';
import { kindOf, MAX_DETAIL, namedApart, quotesOf, sentence, SEVERITY_RANK, within, wordsOf } from './review-repeats';

export interface Join {
  /** the finding that stands for the group, as the report holds it */
  into: ReviewFinding;
  /** how many findings it stands for */
  joined: number;
}

/** A title with fewer content words ("Typo in heading") fits two faults as well as one. */
const MIN_TITLE_WORDS = 3;
/** How many of the other pages the detail of a finding names; `alsoOn` holds them all. */
const MAX_PAGES_SAID = 10;

/** `text` names this route, not one that only starts or ends like it (`/a` is not in `/about`, `/a/b` or `/x/a`). */
export function namesRoute(text: string, route: string): boolean {
  const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // the host of a written address is no part of a route
  return new RegExp(`(?<![\\w/-])${escaped}(?![\\w-]|/[\\w[:-]|\\.\\w)`).test(text.replace(/https?:\/\/[^/\s]+/g, ' '));
}

/** A title as it is compared: its words in their order, without case, punctuation and articles. */
const titleKey = (title: string): string => (title.toLowerCase().match(/[\p{L}\p{N}$€£%]+/gu) ?? []).filter((word) => !/^(?:a|an|the)$/.test(word)).join(' ');

/** Categories whose fault is the words themselves: two quoted texts are two faults, whatever the title says. */
const OF_THE_WORDS: ReadonlySet<ReviewFinding['category']> = new Set(['wording', 'content', 'consistency']);

/** A title that says enough to name one fault on whatever page it is read, with no quoted text beside it. */
export const namesOneFault = (title: string, category: ReviewFinding['category']): boolean => !OF_THE_WORDS.has(category) && wordsOf(title).size >= MIN_TITLE_WORDS;

/** The pages of a list, the first ten by name and the rest by count. */
export function pagesSaid(routes: readonly string[], shown = Math.min(routes.length, MAX_PAGES_SAID)): string {
  const more = routes.length - shown;
  return `${routes.slice(0, shown).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** The title alone, or the same kind of fault at the same quoted texts, names one fault. */
function sameElement(a: ReviewFinding, b: ReviewFinding): boolean {
  const [one, other] = [quotesOf(a), quotesOf(b)];
  const quoted = one.size > 0 && other.size > 0;
  const specific = wordsOf(a.title).size >= MIN_TITLE_WORDS;
  if (titleKey(a.title) === titleKey(b.title)) {
    if (quoted && OF_THE_WORDS.has(a.category)) return within(one, other) || within(other, one);
    // a page template shows one fault with its own text on every page; a short title needs the same quoted texts
    return specific || (quoted && one.size === other.size && within(one, other));
  }
  const kind = kindOf(a.title);
  if (!quoted || kind === undefined || kind !== kindOf(b.title) || one.size !== other.size || !within(one, other)) return false;
  const [short, long] = [wordsOf(a.title), wordsOf(b.title)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return short.size >= 2 && within(short, long);
}

/** Two findings of one page are never joined: one reader that wrote two there meant two. */
const oneFault = (a: ReviewFinding, b: ReviewFinding): boolean =>
  a.route !== b.route && a.category === b.category && (a.viewport === undefined || b.viewport === undefined || a.viewport === b.viewport) && !namedApart(a, b) && sameElement(a, b);

/** The routes of the findings beside `route`, each once, in the order they stand. */
export const otherRoutes = (route: string, findings: readonly ReviewFinding[]): string[] => [...new Set(findings.flatMap((f) => [f.route, ...(f.alsoOn ?? [])]))].filter((r) => r !== route);

/** The findings of a group as one: the first of the worst rating, with every page of the group. */
function standFor(group: readonly ReviewFinding[]): ReviewFinding {
  const lead = group.reduce((top, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[top.severity] ? f : top));
  const { alsoOn: _own, ...finding } = { ...lead };
  const pages = otherRoutes(lead.route, group);
  const loss = finding.loss ?? group.find((f) => f.loss !== undefined)?.loss;
  const suggestion = finding.suggestion ?? group.find((f) => f.suggestion !== undefined)?.suggestion;
  if (group.some((f) => f.viewport === undefined)) delete finding.viewport;
  return { ...finding, ...(loss === undefined ? {} : { loss }), ...(suggestion === undefined ? {} : { suggestion }), ...(pages.length === 0 ? {} : { alsoOn: pages }) };
}

/**
 * The finding with its other pages said in its detail too, for a reader of the detail alone. Pages the detail names already
 * are not repeated, and nothing is added that the 1000 characters do not hold.
 */
function saidInDetail(finding: ReviewFinding): ReviewFinding {
  const unsaid = (finding.alsoOn ?? []).filter((route) => route === '/' || !namesRoute(finding.detail, route));
  for (let shown = Math.min(unsaid.length, MAX_PAGES_SAID); shown > 0; shown -= 1) {
    const detail = `${sentence(finding.detail)} Also on: ${pagesSaid(unsaid, shown)}.`;
    if (detail.length <= MAX_DETAIL) return { ...finding, detail };
  }
  return finding;
}

/** The findings with those of one fault on several pages joined, in the order of the first of each, and what was joined. */
export function joinAcrossPages(findings: readonly ReviewFinding[]): { findings: ReviewFinding[]; joins: Join[] } {
  const groups: ReviewFinding[][] = [];
  for (const finding of findings) {
    const group = groups.find((members) => members.every((member) => oneFault(member, finding)));
    if (group === undefined) groups.push([finding]);
    else group.push(finding);
  }
  const joins: Join[] = [];
  const out = groups.map((group) => {
    const finding = saidInDetail(standFor(group));
    if (group.length > 1) joins.push({ into: finding, joined: group.length });
    return finding;
  });
  return { findings: out, joins };
}
