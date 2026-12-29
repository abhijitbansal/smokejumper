/**
 * Usability ideas of the AI review (D596): the text of the pack that asks for them, and which of an answer's ideas are kept.
 * An idea is no finding: it is in no count, gates nothing, and one that says what a finding says is dropped. Pure.
 */
import { MAX_IDEAS_PER_PAGE, MAX_IDEAS_PER_RUN, type Report, type ReviewFinding, type ReviewIdea } from '@smokejumper/core';
import { quotesOf, withoutQuotes, wordsOf } from './review-repeats';
import { siteValue } from './review-paths';

/** The section of `pack.md`, after the rules of the findings. */
export const IDEAS_SECTION: readonly string[] = [
  '## Usability ideas',
  '',
  'Optional, and apart from the findings: what would make a page easier to use, though nothing on it is wrong. Look for: more text than the page needs, several buttons of equal weight, a main action that is hard to find, a form that asks for more than it needs, an order that is unclear.',
  '',
  `Add them to the answer as \`ideas\`: at most ${MAX_IDEAS_PER_PAGE} for a page and ${MAX_IDEAS_PER_RUN} in all (more are cut). Each has \`title\` (1 to 120 characters), \`page\` (a route of this pack), \`evidence\` (what is on the page: a count, a quote of its text, or the box in a named screenshot; 1 to 500) and \`suggestion\` (one concrete change; 1 to 500).`,
  '',
  'An idea is no problem: what is wrong belongs in `findings`, and an idea that repeats a finding is dropped. No general advice that would fit any site ("improve the hierarchy", "add white space"). None is a fine answer.',
  '',
];

const titleKey = (title: string): string => [...wordsOf(title)].sort().join(' ');
/** A title of fewer content words fits two things as well as one. */
const MIN_WORDS = 3;

const within = (small: ReadonlySet<string>, large: ReadonlySet<string>): boolean => [...small].every((word) => large.has(word));
const sharing = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => [...a].some((word) => b.has(word));

/** The words of one title are all in the other, the shorter of them long enough to name one thing. */
function sameWords(a: string, b: string): boolean {
  const [short, long] = [wordsOf(a), wordsOf(b)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return short.size >= MIN_WORDS && within(short, long);
}

/** Words that any change is told with: they do not say what is asked for. */
const TELLING = new Set('make change use put set give keep add remove let show one more less other than so then only instead into each all page text heading button link section'.split(' '));
/** This share of the words of the shorter request, and at least two words, are in the other one too. */
const SAME_ASK = 0.6;
const asks = (suggestion: string): string[] => [...wordsOf(withoutQuotes(suggestion))].filter((word) => !TELLING.has(word));

/** Both ask for the same change. A finding without a `suggestion` asks for none that can be compared. */
function asksTheSame(idea: ReviewIdea, finding: ReviewFinding): boolean {
  if (finding.suggestion === undefined) return false;
  const [mine, theirs] = [asks(idea.suggestion), asks(finding.suggestion)];
  const shared = mine.filter((word) => theirs.includes(word)).length;
  return shared >= 2 && shared >= SAME_ASK * Math.min(mine.length, theirs.length);
}

/**
 * The idea says again what the finding says of its page: the same title, or the same change asked for on the same element. A
 * quoted text alone is where both look, not what they say. In doubt it does not: a kept repeat costs a reader one line.
 */
function saysAgain(idea: ReviewIdea, finding: ReviewFinding): boolean {
  if (finding.route !== idea.page && finding.alsoOn?.includes(idea.page) !== true) return false;
  if (titleKey(finding.title) === titleKey(idea.title) || sameWords(idea.title, finding.title)) return true;
  const quoted = quotesOf(finding);
  const theirs = quotesOf({ ...finding, title: idea.title, detail: idea.suggestion, evidence: idea.evidence });
  return (sharing(theirs, quoted) || sharing(wordsOf(idea.title), wordsOf(finding.title))) && asksTheSame(idea, finding);
}

/** The idea says what a code check of the page reports, by the words of its title. */
const checked = (idea: ReviewIdea, check: Report['findings'][number]): boolean => {
  const words = wordsOf(idea.title);
  return check.route === idea.page && check.status === 'new' && words.size >= MIN_WORDS && within(words, wordsOf(check.message));
};

const named = (idea: ReviewIdea): string => `${JSON.stringify(idea.title)} (${siteValue(idea.page)})`;

export interface KeptIdeas {
  ideas: ReviewIdea[];
  /** one line for each idea that was dropped, and one for each limit that cut some */
  lines: string[];
}

/** The ideas that repeat no finding and no earlier idea of their page, in the order given, at most 3 a page and 10 in all. */
export function keptIdeas(given: readonly ReviewIdea[], findings: readonly ReviewFinding[], code: Report['findings']): KeptIdeas {
  const lines: string[] = [];
  const own = given.filter((idea, i) => {
    const finding = findings.find((f) => saysAgain(idea, f));
    const check = code.find((c) => checked(idea, c));
    const earlier = given.slice(0, i).some((other) => other.page === idea.page && titleKey(other.title) === titleKey(idea.title));
    const why = finding !== undefined ? `it repeats the finding ${JSON.stringify(finding.title)}` : check !== undefined ? `it repeats the code check ${check.source}` : earlier ? 'it is there twice' : undefined;
    if (why !== undefined) lines.push(`dropped the usability idea ${named(idea)}: ${why}`);
    return why === undefined;
  });
  const overPage = own.filter((idea, i) => own.slice(0, i).filter((other) => other.page === idea.page).length >= MAX_IDEAS_PER_PAGE);
  const paged = own.filter((idea) => !overPage.includes(idea));
  const overRun = paged.slice(MAX_IDEAS_PER_RUN);
  for (const [cut, limit] of [[overPage, `${MAX_IDEAS_PER_PAGE} a page`], [overRun, `${MAX_IDEAS_PER_RUN} a run`]] as const) {
    if (cut.length > 0) lines.push(`cut ${cut.length} usability ${cut.length === 1 ? 'idea' : 'ideas'} over the limit of ${limit}: ${cut.map(named).join(', ')}`);
  }
  return { ideas: paged.slice(0, MAX_IDEAS_PER_RUN), lines };
}
