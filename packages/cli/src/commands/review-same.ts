/**
 * The one finding that stands for a group of `same`, with what each of the group adds: whole when all of it fits, else each
 * in the shortest form that is of use, and as many as fit in full. And whether the title of the first still holds for all.
 */
import type { ReviewFinding } from '@smokejumper/core';
import { alone, asOne, otherPages, pagesSaid } from './review-join';
import { namesRoute } from './review-paths';
import { normalText, regionsOf, sentence, type Placed } from './review-repeats';

/** The longest `evidence`, `loss` and `suggestion` an answer may hold (`reviewFindingSchema`). */
const MAX_TEXT = 500;
/** An evidence up to this length is short as it is. */
const SHORT = 80;

const QUOTE = /"[^"\n]{1,80}"|“[^”\n]{1,80}”|«[^»\n]{1,80}»/;
const PICTURE = /screenshots\/[^\s"'`“”<>(),;]+|[^\s"'`“”<>(),;/]*@\d+(?:-(?:part\d+|full))?\.png/;

/** The words of one other finding for one field: from nothing over its short form to all of it. */
interface Forms {
  route: string;
  /** absent when the full text is short enough to be the only form */
  short?: string;
  full: string;
}
type Level = 'none' | 'short' | 'full';

/** The title, and the text of the element when the title does not hold it: what names a fault in a few words. */
function shortDetail({ title, at }: ReviewFinding): string {
  return at === undefined || normalText(title).includes(normalText(at)) ? title : `${title} ("${at}")`;
}

/** What a reader can check: the first quoted text and the first picture named, else the start of the evidence. */
function shortEvidence({ evidence }: ReviewFinding): string {
  if (evidence.length <= SHORT) return evidence;
  const found = [QUOTE.exec(evidence)?.[0], PICTURE.exec(evidence)?.[0]].filter((part) => part !== undefined);
  return found.length > 0 ? found.join(' in ') : `${[...evidence].slice(0, SHORT).join('').replace(/\s+\S*$/, '')}…`;
}

/** The text of the first and, under their pages, the words of the others at their levels; each text once. */
function written(own: string | undefined, forms: readonly Forms[], levels: readonly Level[]): { text: string | undefined; routes: string[] } {
  const said = new Map<string, { text: string; routes: string[] }>();
  forms.forEach(({ route, short, full }, i) => {
    const text = levels[i] === 'full' ? full : levels[i] === 'short' ? (short ?? full) : '';
    if (text === '' || normalText(text) === normalText(own ?? '')) return;
    const entry = said.get(normalText(text)) ?? { text, routes: [] };
    if (!entry.routes.includes(route)) entry.routes.push(route);
    said.set(normalText(text), entry);
  });
  const theirs = [...said.values()];
  const parts = [...(own ? [own] : []), ...theirs.map((t) => `On ${pagesSaid(t.routes)}: ${t.text}`)];
  if (parts.length === 0) return { text: undefined, routes: [] };
  return { text: parts.map((part, i) => (i === parts.length - 1 ? part : sentence(part))).join(' '), routes: theirs.flatMap((t) => t.routes) };
}

/** The level of each of the others: the short form of as many as fit, in their order, and then the whole text of as many as fit. */
function fitted(forms: readonly Forms[], fits: (levels: readonly Level[]) => boolean): Level[] {
  let levels: Level[] = forms.map((form) => (form.full === '' ? 'full' : 'none'));
  for (const level of ['short', 'full'] as const) {
    for (const i of forms.keys()) {
      if (levels[i] === 'full' || (level === 'full' && levels[i] === 'none')) continue;
      const next = levels.with(i, level);
      if (fits(next)) levels = next;
    }
  }
  return levels;
}

/** `text` with the pages that no part of it names, by name or by count; `undefined` when neither fits. */
function withPages(text: string, unsaid: readonly string[], room: number): string | undefined {
  if (unsaid.length === 0) return text.length <= room ? text : undefined;
  const counted = `Also on ${unsaid.length} more ${unsaid.length === 1 ? 'page' : 'pages'}.`;
  return [`Also on: ${pagesSaid(unsaid)}.`, counted].map((said) => `${sentence(text)} ${said}`).find((made) => made.length <= room);
}

/**
 * The members as one finding, the first leading and never shortened for the others. `kept` holds for each of the others what
 * is kept of it, or `undefined` for one whose words are all there. `room`: the most characters of the detail.
 */
export function oneOf(members: readonly ReviewFinding[], room: number): { finding: ReviewFinding; kept: Array<string[] | undefined> } {
  const [lead, ...others] = members as [ReviewFinding, ...ReviewFinding[]];
  const whole = asOne(members);
  if (whole !== undefined && whole.detail.length <= room) return { finding: whole, kept: others.map(() => undefined) };

  const pages = otherPages(members);
  const details = others.map((f): Forms => ({ route: f.route, short: shortDetail(f), full: f.detail }));
  const detailOf = (levels: readonly Level[]): string | undefined => {
    const { text, routes } = written(lead.detail, details, levels);
    return withPages(text as string, pages.filter((route) => !routes.includes(route)), room);
  };
  const detailLevels = fitted(details, (levels) => detailOf(levels) !== undefined);
  const listed = pages.length === 0 ? {} : { alsoOn: pages };
  const finding: ReviewFinding = { ...lead, ...listed };
  // not even the pages fit behind the words of the first: their end gives way, and the count is said
  finding.detail = detailOf(detailLevels) ?? alone(finding).detail;

  const evidences = others.map((f): Forms => ({ route: f.route, short: shortEvidence(f), full: f.evidence }));
  const evidenceLevels = fitted(evidences, (levels) => (written(lead.evidence, evidences, levels).text as string).length <= MAX_TEXT);
  finding.evidence = written(lead.evidence, evidences, evidenceLevels).text as string;

  const rest = (['loss', 'suggestion'] as const).map((field) => {
    const forms = others.map((f): Forms => ({ route: f.route, full: f[field] ?? '' }));
    const levels = fitted(forms, (at) => (written(lead[field], forms, at).text ?? '').length <= MAX_TEXT);
    const { text } = written(lead[field], forms, levels);
    if (text !== undefined) finding[field] = text;
    return levels.map((level) => level === 'none');
  });

  const kept = others.map((_, i) => {
    const [detail, evidence] = [detailLevels[i], evidenceLevels[i]];
    if (detail === 'full' && evidence === 'full' && rest.every((missing) => missing[i] === false)) return undefined;
    return ['page', ...(detail === 'full' ? ['detail'] : detail === 'short' ? ['title'] : []), ...(evidence === 'full' ? ['evidence'] : evidence === 'short' ? ['short evidence'] : [])];
  });
  return { finding, kept };
}

/** The words of a page's address as a title says them: `/case-studies` is the `case studies` page. */
const pageName = (route: string): string => (route === '/' ? '(?:home|start|front)' : (route.split('/').filter((part) => !/^[[:]/.test(part)).pop() ?? '').replace(/[-_]+/g, ' ').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

/** The one page or part of a page that the title of `lead` names and another member is not of; `undefined` when it holds for all. */
function narrowPart(lead: ReviewFinding, others: readonly ReviewFinding[], elsewhere: readonly string[]): string | undefined {
  const { title, route } = lead;
  if (elsewhere.length > 0) {
    if (route.length > 1 && namesRoute(title, route)) return route;
    const page = pageName(route) === '' ? null : new RegExp(`\\b${pageName(route)} ?page\\b`, 'i').exec(title);
    if (page !== null) return `the ${page[0].toLowerCase()}`;
  }
  const textOf = (f: ReviewFinding): string => `${f.title}\n${f.detail}\n${f.evidence}`.toLowerCase();
  const section = /(?<!\b(?:a|the|this|that|each|every|one|same|first|last|next)) ?\b(?!(?:a|the|this|that|each|every|one|same|first|last|next|current|active|selected|open|visible|whole|other) )([\p{L}\p{N}-]+) section\b/iu.exec(title)?.[0]?.trim().toLowerCase();
  // "Header links are cut" on several pages is one fault of what they share; "a card in the footer" is of one place
  const shared = elsewhere.length > 0 && [...regionsOf(title)].some((part) => new RegExp(`^(?:the |a )?${part}\\b`, 'i').test(title));
  const parts = [...(section === undefined ? [] : [section]), ...(shared ? [] : regionsOf(title))];
  const missing = parts.find((part) => others.some((other) => !textOf(other).includes(part)));
  return missing === undefined ? undefined : `the ${missing}`;
}

/** One line when the title of a joined finding names one page or part and the finding covers others; none when it holds for all. */
export function narrowTitle(members: readonly Placed[]): string[] {
  const [first, ...others] = members as [Placed, ...Placed[]];
  const partOf = (one: Placed): string | undefined => {
    const rest = members.filter((m) => m !== one).map((m) => m.finding);
    return narrowPart(one.finding, rest, otherPages([one.finding, ...rest]));
  };
  const named = partOf(first);
  if (named === undefined) return [];
  const pages = otherPages(members.map((m) => m.finding));
  const covers = pages.length > 0 ? pagesSaid(pages) : 'other parts of the page';
  const better = others.find((other) => partOf(other) === undefined);
  const refOf = ({ file, index }: Placed): string => `${file}#${index}`;
  const swap = better === undefined ? '' : `put ${refOf(better)} ${JSON.stringify(better.finding.title)} first in "same", or `;
  return [`the title ${JSON.stringify(first.finding.title)} names ${named}, and the joined finding also covers ${covers}: ${swap}change the title of ${refOf(first)} to one that is true of every page`];
}
