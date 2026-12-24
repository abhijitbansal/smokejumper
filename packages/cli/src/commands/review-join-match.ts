/**
 * Whether two findings of two pages name one fault. A wrong join hides a fault, so every rule asks for the same text or
 * the same title, and in doubt the two stay. Pure and symmetric.
 */
import type { ReviewFinding } from '@smokejumper/core';
import { kindOf, namedApart, quotesIn, quotesOf, outsideQuotes, within, wordsOf } from './review-repeats';

/** A title with fewer content words ("Typo in heading") fits two faults as well as one. */
const MIN_TITLE_WORDS = 3;

/** Categories whose fault is the words themselves: two quoted texts are two faults, whatever the title says. */
const OF_THE_WORDS: ReadonlySet<ReviewFinding['category']> = new Set(['wording', 'content', 'consistency']);

/** A picture that is content of its page: the same text in two of them is two places to correct. */
const DRAWING = /\b(?:diagrams?|flowcharts?|charts?|graphs?|infographics?|illustrations?|figures?|drawings?)\b/i;

/** A title that says enough to name one fault on whatever page it is read, with no quoted text beside it. */
export const namesOneFault = (title: string, category: ReviewFinding['category']): boolean => !OF_THE_WORDS.has(category) && wordsOf(title).size >= MIN_TITLE_WORDS;

/** A title as it is compared: its words in their order, without case, punctuation and articles. */
const titleKey = (title: string): string => (title.toLowerCase().match(/[\p{L}\p{N}$€£%]+/gu) ?? []).filter((word) => !/^(?:a|an|the)$/.test(word)).join(' ');

/** A detail as it is compared: without case, spacing and the full stop at its end. */
export const detailKey = (detail: string): string => detail.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && within(a, b);
const titleQuotes = (f: ReviewFinding): Set<string> => new Set(quotesIn(f.title));

/**
 * Both quote, and not the same texts. Where both titles quote, the title says which texts the fault is about and what a
 * detail quotes beside them is its surroundings; in the categories of the words every quoted text counts.
 */
export function quotedApart(a: ReviewFinding, b: ReviewFinding): boolean {
  const titles = [titleQuotes(a), titleQuotes(b)] as const;
  const ofTheTitle = titles[0].size > 0 && titles[1].size > 0 && !OF_THE_WORDS.has(a.category) && !OF_THE_WORDS.has(b.category);
  const [one, other] = ofTheTitle ? titles : [quotesOf(a), quotesOf(b)];
  return one.size > 0 && other.size > 0 && !sameSet(one, other);
}

const shared = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => [...a].filter((word) => b.has(word)).length;

/**
 * Two wordings of one fault: both titles quote the same text and half of the words of the longer one are in the other.
 * Half of the shorter one, and two words at least, must be shared beside the quoted text too: the quoted name of a button
 * with "does nothing" and with "has no label" is two faults.
 */
function wordedAlike(a: ReviewFinding, b: ReviewFinding): boolean {
  const [one, other] = [titleQuotes(a), titleQuotes(b)];
  if (one.size === 0 || !sameSet(one, other)) return false;
  const [words, others] = [wordsOf(a.title), wordsOf(b.title)];
  if (shared(words, others) * 2 < Math.max(words.size, others.size)) return false;
  const beside = (title: string): Set<string> => wordsOf(outsideQuotes(title));
  const [mine, theirs] = [beside(a.title), beside(b.title)];
  const both = shared(mine, theirs);
  return both >= 2 && both * 2 >= Math.min(mine.size, theirs.size);
}

/** One kind of fault at the same quoted texts, the words of one title all in the other. */
function sameKindAtTexts(a: ReviewFinding, b: ReviewFinding): boolean {
  const [one, other] = [quotesOf(a), quotesOf(b)];
  if (one.size === 0 || !sameSet(one, other) || kindOf(a.title) === undefined || kindOf(a.title) !== kindOf(b.title)) return false;
  const [short, long] = [wordsOf(a.title), wordsOf(b.title)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return short.size >= 2 && within(short, long);
}

const oneTitle = (a: ReviewFinding, b: ReviewFinding): boolean => titleKey(a.title) === titleKey(b.title) && (wordsOf(a.title).size >= MIN_TITLE_WORDS || (quotesOf(a).size > 0 && sameSet(quotesOf(a), quotesOf(b))));

/** The title, the quoted texts and the category say one fault. */
function sameElement(a: ReviewFinding, b: ReviewFinding): boolean {
  if (quotedApart(a, b)) return false;
  // a text inside a drawing of one page is not the same text inside a drawing of another
  if (DRAWING.test(a.title) && DRAWING.test(b.title) && quotesOf(a).size + quotesOf(b).size > 0) return false;
  if (a.category !== b.category) {
    const seen = new Set([a.category, b.category]);
    return seen.has('visual') && seen.has('layout') && oneTitle(a, b);
  }
  if (OF_THE_WORDS.has(a.category) && detailKey(a.detail) !== detailKey(b.detail)) {
    const [one, other] = [quotesOf(a), quotesOf(b)];
    if (one.size === 0 || !sameSet(one, other)) return false;
  }
  if (oneTitle(a, b) || sameKindAtTexts(a, b)) return true;
  const [mine, theirs] = [kindOf(a.title), kindOf(b.title)];
  return (mine === undefined || theirs === undefined || mine === theirs) && wordedAlike(a, b);
}

/** Two findings of one page are never joined: one reader that wrote two there meant two. */
export const oneFault = (a: ReviewFinding, b: ReviewFinding): boolean =>
  a.route !== b.route && (a.viewport === undefined || b.viewport === undefined || a.viewport === b.viewport) && !namedApart(a, b) && sameElement(a, b);
