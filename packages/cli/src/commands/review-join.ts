/**
 * One fault filed once per page is one finding: the header, the footer, a notice or a product template shows it on every
 * page. Findings of different routes are one only when category, title and quoted texts are equal, so the join is a
 * grouping by one key. It loses nothing its members said, and names only their own routes. Pure.
 */
import { reviewFindingSchema, type ReviewFinding } from '@smokejumper/core';
import { instructionOf, MAX_DETAIL, otherInstruction, quotesOf, sentence, SEVERITY_RANK, wordsOf } from './review-repeats';

export interface Join {
  /** the finding that stands for the group, as the report holds it */
  into: ReviewFinding;
  /** how many findings it stands for */
  joined: number;
}

/** How many of the other pages a text of a finding names; `alsoOn` holds them all. */
const MAX_PAGES_SAID = 10;

/** A title with fewer content words ("Typo in heading") fits two faults as well as one. */
const MIN_TITLE_WORDS = 3;

/** Categories whose fault is the words themselves. */
const OF_THE_WORDS: ReadonlySet<ReviewFinding['category']> = new Set(['wording', 'content', 'consistency']);

/** A title that says enough to name one fault on whatever page it is read, with no quoted text beside it. */
export const namesOneFault = (title: string, category: ReviewFinding['category']): boolean => !OF_THE_WORDS.has(category) && wordsOf(title).size >= MIN_TITLE_WORDS;

/** A title as it is compared: without case, quote marks, the punctuation behind a word and articles. */
const titleKey = (title: string): string =>
  title
    .toLowerCase()
    .replace(/["“”„‘’'`«»「」]/g, '')
    .replace(/[.,;:!?…]+(?=\s|$)/g, '')
    .split(/\s+/)
    .filter((word) => !/^(?:|a|an|the)$/.test(word))
    .join(' ');

/** A text as it is compared: without case, spacing and the full stop at its end. */
const textKey = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');

/** What findings of two routes must share to be one. */
function keyOf(finding: ReviewFinding): string {
  const quotes = [...quotesOf(finding)].sort();
  // with no quoted text a title of the words does not say which words: then only the same detail does
  const words = OF_THE_WORDS.has(finding.category) && quotes.length === 0 ? textKey(finding.detail) : '';
  // the report holds one width or none, and it must hold on every page of the finding
  return JSON.stringify([finding.category, titleKey(finding.title), quotes, finding.viewport ?? null, words]);
}

/** The pages of a list, the first ten by name and the rest by count. */
export function pagesSaid(routes: readonly string[]): string {
  const more = routes.length - MAX_PAGES_SAID;
  return `${routes.slice(0, MAX_PAGES_SAID).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

const byName = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });
/** The order of the members of a group: by what the findings say, never by where they stood. */
const byContent = (a: ReviewFinding, b: ReviewFinding): number =>
  SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || byName(a.route, b.route) || a.title.localeCompare(b.title) || JSON.stringify(a).localeCompare(JSON.stringify(b));

const TEXTS = ['detail', 'evidence', 'loss', 'suggestion'] as const;

/** What `others` say in `field` that `lead` does not, each text once with the pages that have it. */
function theirsIn(field: (typeof TEXTS)[number], lead: ReviewFinding, others: readonly ReviewFinding[]): Array<{ text: string; routes: string[] }> {
  const said = new Map<string, { text: string; routes: string[] }>();
  for (const { route, [field]: text } of others) {
    if (!text || textKey(text) === textKey(lead[field] ?? '')) continue;
    const entry = said.get(textKey(text)) ?? { text, routes: [] };
    entry.routes.push(route);
    said.set(textKey(text), entry);
  }
  return [...said.values()];
}

const counted = (n: number): string => `Also on ${n} more ${n === 1 ? 'page' : 'pages'}.`;

/** The routes of the findings beside that of the first, each once. */
export const otherPages = (members: readonly ReviewFinding[]): string[] =>
  [...new Set(members.flatMap((f) => [f.route, ...(f.alsoOn ?? [])]))].filter((route) => route !== members[0]?.route).sort(byName);

/**
 * The findings as one, the first of them leading: what the others say in a field stands behind what it says there, under
 * their pages, and the pages no part of the detail names follow it. `undefined` when that does not fit the schema.
 */
export function asOne(members: readonly ReviewFinding[]): ReviewFinding | undefined {
  const [lead, ...others] = members as [ReviewFinding, ...ReviewFinding[]];
  const { alsoOn: _own, ...finding } = { ...lead };
  // what one member rests on, the whole rests on
  const instruction = instructionOf(members);
  if (instruction !== undefined) finding.instruction = instruction;
  const pages = otherPages(members);
  if (pages.length > 0) Object.assign(finding, { alsoOn: pages });
  const named = new Set<string>();
  for (const field of TEXTS) {
    const theirs = theirsIn(field, lead, others);
    if (theirs.length === 0) continue;
    const own = lead[field] === undefined || lead[field] === '' ? [] : [lead[field]];
    const parts = [...own, ...theirs.map((t) => `On ${pagesSaid(t.routes)}: ${t.text}`)];
    finding[field] = parts.map((part, i) => (i === parts.length - 1 ? part : sentence(part))).join(' ');
    if (field === 'detail') for (const route of theirs.flatMap((t) => t.routes)) named.add(route);
  }
  const unsaid = pages.filter((route) => !named.has(route));
  const details = unsaid.length === 0 ? [finding.detail] : [`Also on: ${pagesSaid(unsaid)}.`, counted(unsaid.length)].map((said) => `${sentence(finding.detail)} ${said}`);
  return details.map((detail) => ({ ...finding, detail })).find((made) => reviewFindingSchema.safeParse(made).success);
}

/**
 * A finding by itself, its own `alsoOn` said in its detail. A reader of the detail alone must learn there are more pages,
 * so where there is no room for that the end of the detail gives way.
 */
export function alone(finding: ReviewFinding): ReviewFinding {
  const said = asOne([finding]);
  if (said !== undefined) return said;
  const pages = otherPages([finding]);
  const count = ` ${counted(pages.length)}`;
  // the schema counts characters, so the cut does too: none is left in half
  const kept = [...finding.detail].slice(0, MAX_DETAIL - count.length - 1).join('');
  const space = kept.lastIndexOf(' ');
  return { ...finding, alsoOn: pages, detail: `${kept.slice(0, space > 0 ? space : kept.length)}…${count}` };
}

/** A group as one finding of as many members as fit in one; the others stay as they were. */
function folded(group: readonly ReviewFinding[]): Array<{ finding: ReviewFinding; members: ReviewFinding[] }> {
  const [first, ...rest] = [...group].sort(byContent) as [ReviewFinding, ...ReviewFinding[]];
  // two of one page under one key: the reader meant two, and which of them another page has is not known
  const onePageEach = new Set(group.map((f) => f.route)).size === group.length;
  const members = [first];
  const apart: ReviewFinding[] = [];
  let finding = alone(first);
  for (const next of rest) {
    const together = onePageEach && !otherInstruction(finding, next) ? asOne([...members, next]) : undefined;
    if (together === undefined) apart.push(next);
    else {
      members.push(next);
      finding = together;
    }
  }
  return [{ finding, members }, ...apart.map((left) => ({ finding: alone(left), members: [left] }))];
}

/**
 * The findings with those of one fault on several pages joined, in the order of the first of each, and what was joined. Those
 * of `settled` stay as they are: the reader already said what belongs to them. `members` holds, for each finding, those it was made of.
 */
export function joinAcrossPages(findings: readonly ReviewFinding[], settled: ReadonlySet<ReviewFinding> = new Set()): { findings: ReviewFinding[]; joins: Join[]; members: ReviewFinding[][] } {
  const groups = new Map<string, ReviewFinding[]>();
  for (const finding of findings) {
    if (settled.has(finding)) continue;
    const key = keyOf(finding);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [finding]);
    else group.push(finding);
  }
  const place = new Map(findings.map((finding, i) => [finding, i]));
  const firstPlace = (members: readonly ReviewFinding[]): number => Math.min(...members.map((m) => place.get(m) as number));
  const asSettled = findings.filter((finding) => settled.has(finding)).map((finding) => ({ finding, members: [finding] }));
  const out = [...[...groups.values()].flatMap(folded), ...asSettled].sort((a, b) => firstPlace(a.members) - firstPlace(b.members));
  return { findings: out.map((o) => o.finding), joins: out.filter((o) => o.members.length > 1).map((o) => ({ into: o.finding, joined: o.members.length })), members: out.map((o) => o.members) };
}
