/** What an ingest says of the findings it was given, and what `review --ingest --check` prints of them (D532). */
import { REVIEW_LEVELS, type ReviewFinding } from '@smokejumper/core';
import { plainLine } from '../text';
import { pagesSaid } from './review-join';
import type { mergeAnswers } from './review-merge';
import { quotesOf, wordsOf, type Placed } from './review-repeats';

type Merged = Extract<ReturnType<typeof mergeAnswers>, { ok: true }>;

const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** `3 high, 1 low`: how many findings of each level, without the levels that have none. */
export const levelsOf = (findings: ReadonlyArray<{ severity: string }>): string =>
  REVIEW_LEVELS.flatMap((level) => {
    const n = findings.filter((f) => f.severity === level).length;
    return n === 0 ? [] : [`${n} ${level}`];
  }).join(', ');

const named = ({ title, route }: ReviewFinding): string => `${JSON.stringify(title)} (${route})`;

/** What the answers say is one problem or none, a line each. */
export function decisionLines({ decided }: Merged): string[] {
  const joins = (decided?.joins ?? []).map(({ into, members, by, isShortened }) => {
    const pages = into.alsoOn === undefined ? '' : `: also on ${pagesSaid(into.alsoOn)}`;
    const each = members.map((m) => `${refOf(m)} ${JSON.stringify(m.finding.title)}`).join(', ');
    return `joined ${members.length} findings into ${named(into)}, as ${by} says${pages}; of ${each}${isShortened ? '; the words of the others did not fit and are left out' : ''}`;
  });
  const left = (decided?.leftOut ?? []).map(({ file, index, finding, why }) => `left out ${file} findings[${index}] ${named(finding)}: ${why}`);
  return [...joins, ...left].map(plainLine);
}

/** The repeats the tool dropped by itself, a line each. */
export const droppedLines = ({ dropped }: Merged): string[] => (dropped ?? []).map((d) => `dropped ${plainLine(`${d.file} findings[${d.index}] ${named(d.finding)}: ${d.reason}`)}`);

/** The findings of different pages that the tool joined by itself, a line each. */
export const joinedLines = ({ joins }: Merged): string[] => (joins ?? []).map(({ into, joined }) => `joined ${joined} findings into ${plainLine(`${named(into)}: also on ${pagesSaid(into.alsoOn ?? [])}`)}`);

/** Two titles with this share of the words of the shorter one in common are shown to the reader as a likely repeat. */
const ALIKE = 0.6;
const MIN_WORDS = 3;

/** A hint for a reader, never a join: the words of the titles, or a quoted text and the category, are the same. */
function mayBeOne(a: ReviewFinding, b: ReviewFinding): boolean {
  const [short, long] = [wordsOf(a.title), wordsOf(b.title)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  const shared = [...short].filter((word) => long.has(word)).length;
  if (short.size >= MIN_WORDS && shared / short.size >= ALIKE) return true;
  const quotes = quotesOf(b);
  return a.category === b.category && [...quotesOf(a)].some((quote) => quotes.has(quote));
}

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

/** The list a reader decides from: every finding under the name `same` and `leaveOut` take, likely repeats, and the counts. */
export function checkLines(files: ReadonlyArray<{ file: string; findings: readonly ReviewFinding[] }>, merged: Merged): string[] {
  const all = files.flatMap(({ file, findings }) => findings.map((finding, index): Placed => ({ file, index, finding })));
  const settled = new Set([...(merged.decided?.joins ?? []).flatMap((j) => j.members), ...(merged.decided?.leftOut ?? []), ...(merged.dropped ?? [])].map(refOf));
  const likely = likelyRepeats(all.filter((p) => !settled.has(refOf(p))));
  const total = merged.answer.findings.length;
  const lines = [
    ...all.map((p) => `${refOf(p)}  ${p.finding.severity}  ${p.finding.route}  ${p.finding.title}`),
    '',
    ...(likely.length === 0 ? [] : [...likely, '']),
    ...files.map(({ file, findings }) => `${file}: ${counted(findings.length, 'finding')}${findings.length === 0 ? '' : ` (${levelsOf(findings)})`}`),
    `the files are valid: ${counted(total, 'finding')} would be attached; nothing was written`,
  ];
  return lines.map(plainLine);
}
