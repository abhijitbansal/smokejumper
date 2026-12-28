/**
 * Which two findings `review --ingest --check` shows as perhaps one problem: a hint for a reader, never a join. It is given
 * only where one fix would settle both, because a wrong pair costs the reader a look at two findings and a missed one costs
 * a line more in the report. Pure.
 */
import type { ReviewFinding } from '@smokejumper/core';
import { kindOf, namedApart, normalText, quotesOf, wordsOf } from './review-repeats';

/** A title with fewer content words ("Broken image") fits two faults as well as one. */
const MIN_WORDS = 2;

/** Where or how a fault was seen, which is no part of what it is: `on phones`, `at 375 px`, `each other`. */
const SEEN_AT = /\b(?:\d+ ?px|(?:on|at) (?:(?:a|the) )?(?:(?:small|narrow|wide|large) )?(?:phones?|mobile|tablets?|laptops?|desktops?|screens?)|each other|too)\b/g;

/** Opposite sides: a fault at one is not the fault at the other. */
const SIDES: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/\bleft\b/, /\bright\b/],
  [/\btop\b/, /\bbottom\b/],
];

const within = (small: ReadonlySet<string>, large: ReadonlySet<string>): boolean => [...small].every((word) => large.has(word));

/** One of them names a side of the pair and not the other side, and the second finding the reverse. */
function onOtherSides(a: ReviewFinding, b: ReviewFinding): boolean {
  const [one, other] = [a, b].map((f) => `${f.title}\n${f.detail}`.toLowerCase()) as [string, string];
  return SIDES.some(([near, far]) => {
    const only = (text: string, side: RegExp, opposite: RegExp): boolean => side.test(text) && !opposite.test(text);
    return (only(one, near, far) && only(other, far, near)) || (only(one, far, near) && only(other, near, far));
  });
}

/** The texts of the page a finding points at: those it quotes and its `at`. */
const pointsAt = (f: ReviewFinding): Set<string> => new Set([...quotesOf(f), ...(f.at === undefined ? [] : [normalText(f.at)])]);

/** What a title says is wrong, and with what, without where it was seen. */
const faultWords = (f: ReviewFinding): Set<string> => wordsOf(f.title.toLowerCase().replace(SEEN_AT, ' '));

/**
 * Two findings that point at one text and share a word of their titles beside it, or that say the same fault of the same
 * kind of element: every word of the shorter title is in the longer one. Two typos are one only when both quote the word,
 * and two findings that quote different texts are of two elements, however alike their titles.
 */
export function mayBeOne(a: ReviewFinding, b: ReviewFinding): boolean {
  if (namedApart(a, b) || onOtherSides(a, b)) return false;
  const [kind, other] = [kindOf(a.title), kindOf(b.title)];
  if (kind !== undefined && other !== undefined && kind !== other) return false;
  const [mine, theirs] = [pointsAt(a), pointsAt(b)];
  const both = [...mine].filter((text) => theirs.has(text));
  const [short, long] = [faultWords(a), faultWords(b)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  if (both.length > 0) {
    const spoken = wordsOf(both.join(' '));
    return a.category === b.category && [...short].some((word) => long.has(word) && !spoken.has(word));
  }
  if ((mine.size > 0 && theirs.size > 0) || kind === 'spelling' || other === 'spelling') return false;
  return short.size >= MIN_WORDS && within(short, long);
}
