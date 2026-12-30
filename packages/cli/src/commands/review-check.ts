/** What an ingest says of the findings it was given, and what `review --ingest --check` prints of them (D532). */
import { MAX_SUMMARY_BULLETS, measuredPasses, REVIEW_LEVELS, type Report, type ReviewFinding } from '@smokejumper/core';
import { levelOf, SUMMARY_TITLE, summaryLines, unsaidLine, type FindingGroup } from '@smokejumper/report';
import { plainLine } from '../text';
import { pagesSaid } from './review-join';
import type { LeftOut } from './review-decide';
import type { mergeAnswers } from './review-merge';
import { earlierRepeated, leastBullets, liveMembers, problemCards } from './review-summary';
import { mayBeOne } from './review-pairs';
import { listed, SEVERITY_RANK, type Placed } from './review-repeats';
import { narrowTitle } from './review-same';
import { isSmallByItself } from './review-small';

type Merged = Extract<ReturnType<typeof mergeAnswers>, { ok: true }>;

const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** `3 high, 1 low`: how many findings of each level, without the levels that have none. */
export const levelsOf = (findings: ReadonlyArray<{ severity: string }>): string =>
  REVIEW_LEVELS.flatMap((level) => {
    const n = findings.filter((f) => f.severity === level).length;
    return n === 0 ? [] : [`${n} ${level}`];
  }).join(', ');

const named = ({ title, route }: ReviewFinding): string => `${JSON.stringify(title)} (${route})`;

/** What a finding that is left out repeats. A known one of an earlier run keeps its own level and page, so what the finding adds is said. */
function repeated(of: Extract<LeftOut, { kind: 'repeat' }>['of'], { severity, alsoOn }: ReviewFinding): string {
  if (typeof of === 'string') return of.includes('#') ? of : `the code finding ${of}`;
  const also = alsoOn === undefined ? '' : `; this one is also on ${pagesSaid(alsoOn)}`;
  const higher = SEVERITY_RANK[severity] > SEVERITY_RANK[of.severity] ? `, at ${of.severity}; this one is ${severity}: keep the finding if that is right` : '';
  return `the known finding ${JSON.stringify(of.title)} (${of.route}) of the review of ${of.run}, which this report lists as not checked again${higher}${also}`;
}

/** The lines of the report that hold several small findings (D650, D672), with the names of what is in each. */
const smallJoins = ({ smallLines }: Merged): string[] =>
  (smallLines ?? []).map(({ title, count, places }) => `put ${counted(count, 'small finding')} into one line, ${JSON.stringify(title)}: ${places.map(refOf).join(', ')}`);

/** Whether low findings are left that somebody has to sort (D650): those that are small by themselves are not among them. */
function smallNote({ answer, decided }: Merged): string[] {
  const low = answer.findings.filter((f) => f.severity === 'low' && f.small === undefined && !isSmallByItself(f)).length;
  if (decided?.small !== undefined || low < 2) return [];
  return [`${low} findings of severity low are not sorted: name those that only look less tidy in "small" of answer.json, as pack.md says, or write "small": []`];
}

/** What became of `fixes` (D672). */
const fixLines = ({ fixed: { given, unused } = { given: [], unused: [] } }: Merged): string[] => [
  ...(given.length === 0 ? [] : [`wrote what to do into ${counted(given.length, 'finding')}: ${given.join(', ')}`]),
  ...unused.map((why) => `not taken from "fixes": ${why}`),
];

/** The findings that cost a visitor something and do not say what to do: last of the notes, because the list above is long. */
const fixNote = ({ unfixed = [] }: Merged): string[] =>
  unfixed.length === 0
    ? []
    : [`${counted(unfixed.length, 'finding')} above low ${unfixed.length === 1 ? 'does' : 'do'} not say what to do; write it in "fixes" of answer.json, as pack.md says:`, ...unfixed.map((p) => `  ${refOf(p)}  ${p.finding.title}`)];

/** What the answers say is one problem or none, a line each. */
export function decisionLines(merged: Merged): string[] {
  const { decided } = merged;
  const joins = (decided?.joins ?? []).flatMap(({ into, members, by, shortened }) => {
    const pages = into.alsoOn === undefined ? '' : `: also on ${pagesSaid(into.alsoOn)}`;
    const each = members.map((m) => `${refOf(m)} ${JSON.stringify(m.finding.title)}`).join(', ');
    const cut = shortened.map((m) => `${refOf(m)} (its ${listed(m.kept)} ${m.kept.length === 1 ? 'is' : 'are'} kept)`).join(', ');
    const joined = `joined ${members.length} findings into ${named(into)}, as ${by} says${pages}; of ${each}${cut === '' ? '' : `; shortened to fit: ${cut}; the answer files hold the rest`}`;
    return [joined, ...narrowTitle(members)];
  });
  const left = (decided?.leftOut ?? []).map((out) => {
    const why = out.kind === 'wrong' ? `wrong; checked: ${out.checked}` : `repeats ${repeated(out.of, out.finding)}`;
    return `left out ${out.file} findings[${out.index}] ${named(out.finding)}: ${why}`;
  });
  return [...joins, ...left, ...smallJoins(merged), ...fixLines(merged)].map(plainLine);
}

/** The repeats the tool dropped by itself, a line each. */
export const droppedLines = ({ dropped }: Merged): string[] => (dropped ?? []).map((d) => `dropped ${plainLine(`${d.file} findings[${d.index}] ${named(d.finding)}: ${d.reason}`)}`);

/** The findings of different pages that the tool joined by itself, a line each. */
export const joinedLines = ({ joins }: Merged): string[] => (joins ?? []).map(({ into, joined }) => `joined ${joined} findings into ${plainLine(`${named(into)}: also on ${pagesSaid(into.alsoOn ?? [])}`)}`);

const refOf = ({ file, index }: Placed): string => `${file}#${index}`;

/** Each finding with those after it that may be the same problem; one that a line already names starts none of its own. */
function likelyRepeats(open: readonly Placed[]): string[] {
  const said = new Set<Placed>();
  return open.flatMap((one, i) => {
    if (said.has(one)) return [];
    const others = open.slice(i + 1).filter((other) => !said.has(other) && mayBeOne(one.finding, other.finding));
    for (const other of others) said.add(other);
    return others.length === 0 ? [] : [`may be one problem: ${[one, ...others].map(refOf).join(', ')}`];
  });
}

/** The problems of the code checks that `--check` names; the page has all of them. */
const MAX_CODE_LINES = 40;
const LEVELS = ['must', 'should', 'look'] as const;
const LEVEL_WORDS: Record<(typeof LEVELS)[number], string> = { must: 'must fix', should: 'should fix', look: 'worth a look' };

/** A card under the first name a bullet can give it. A report is input: an id that is none cannot be named, and would start a line of a CI log. */
function codeLine(card: FindingGroup, level: string): string[] {
  const live = liveMembers(card);
  const first = live.find((m) => /^[0-9a-f]{12}$/.test(m.id));
  if (first === undefined) return [];
  const pages = new Set(live.map((m) => m.route)).size;
  return [`${first.id}  ${level}  ${first.route}${pages > 1 ? ` and ${counted(pages - 1, 'more page')}` : ''}  ${first.message}`];
}

/** What a summary may name beside the findings of the files (D541): a line for each problem of the code checks, the worst first. */
function codeLines(cards: readonly FindingGroup[]): string[] {
  if (cards.length === 0) return [];
  const lines = LEVELS.flatMap((level) => cards.filter((card) => levelOf(card) === level).flatMap((card) => codeLine(card, LEVEL_WORDS[level])));
  const more = lines.length - MAX_CODE_LINES;
  return ['problems of the code checks:', ...lines.slice(0, MAX_CODE_LINES), ...(more > 0 ? [`and ${more} more, in report.json`] : []), ''];
}

/** What the summary is, or that it is the step that is left; nothing for a run with nothing to name. */
function summaryNote({ summary, decided }: Merged, problems: number): string[] {
  if (summary !== undefined) return [`summary: ${counted(summary.length, 'bullet')}`];
  const least = leastBullets(problems, earlierRepeated(decided));
  if (least === undefined) return [];
  return [`no summary yet: when the findings are settled, add "summary" to answer.json, ${least} to ${MAX_SUMMARY_BULLETS} bullets that name findings of these lists`];
}

/** The failing problems no bullet of the summary names, as the ingest will say them. */
function unsaidNote({ summary, answer }: Merged, codeFindings: Report['findings']): string[] {
  const unsaid = unsaidLine({ findings: codeFindings, review: { summary, findings: answer.findings } });
  return unsaid === undefined ? [] : [plainLine(unsaid)];
}

/** The reviewed pages that are longer than their pictures (D592): nobody looked at the rest, and the report cannot show it. */
export function unseenLines(report: Report, offered: ReadonlyArray<{ route: string; urls: string[] }>, widths: readonly number[]): string[] {
  const urls = new Map(offered.map(({ route, urls }) => [route, new Set(urls)]));
  return measuredPasses(report.pages).flatMap(({ kind, route, url, viewport, slicesEnd }) => {
    if (kind !== 'page' || slicesEnd === undefined || slicesEnd.at >= slicesEnd.of || !widths.includes(viewport) || urls.get(route)?.has(url) !== true) return [];
    return [plainLine(`not seen in full: ${route} at ${viewport} px, where the pictures show the top ${slicesEnd.at} of ${slicesEnd.of} px`)];
  });
}

/** The summary as the terminal shows it once it is attached (D541); nothing without one. */
export function attachedSummary(report: Report | undefined): string[] {
  const lines = report === undefined ? [] : summaryLines(report);
  if (report === undefined || lines.length === 0) return [];
  const unsaid = unsaidLine(report);
  return [`${SUMMARY_TITLE}:`, ...lines.map((line) => `- ${plainLine(line)}`), ...(unsaid === undefined ? [] : [plainLine(unsaid)])];
}

/**
 * The list a reader decides from: every finding under the name `same` and `leaveOut` take, likely repeats, the problems of the code
 * checks under the id a summary takes, and the counts. `codeFindings` is left out for a judge-only pack, which takes no summary. */
export function checkLines(files: ReadonlyArray<{ file: string; findings: readonly ReviewFinding[]; model?: string | undefined }>, merged: Merged, codeFindings?: Report['findings']): string[] {
  const all = files.flatMap(({ file, findings }) => findings.map((finding, index): Placed => ({ file, index, finding })));
  const settled = new Set([...(merged.decided?.joins ?? []).flatMap((j) => j.members), ...(merged.decided?.leftOut ?? []), ...(merged.dropped ?? [])].map(refOf));
  const likely = likelyRepeats(all.filter((p) => !settled.has(refOf(p))));
  const cards = codeFindings === undefined ? [] : problemCards(codeFindings);
  const total = merged.answer.findings.length;
  const lines = [
    ...all.map((p) => `${refOf(p)}  ${p.finding.severity}  ${p.finding.route}  ${p.finding.title}`),
    '',
    ...(likely.length === 0 ? [] : [...likely, '']),
    ...codeLines(cards),
    ...files.map(({ file, findings, model }) => `${file}: ${counted(findings.length, 'finding')}${findings.length === 0 ? '' : ` (${levelsOf(findings)})`}; ${model === undefined ? 'names no model' : `model ${JSON.stringify(model)}`}`),
    ...(codeFindings === undefined ? [] : [...smallNote(merged), ...summaryNote(merged, cards.length + total), ...unsaidNote(merged, codeFindings), ...fixNote(merged)]),
    `the files are valid: ${counted(total, 'finding')} would be attached; nothing was written`,
  ];
  return lines.map(plainLine);
}
