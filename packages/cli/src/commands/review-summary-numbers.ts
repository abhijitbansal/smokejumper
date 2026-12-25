/**
 * The numbers in a bullet of the summary (D541). A reader believes a number, so "four problems" and "5 pages" must be what
 * the bullet names, and any other number in digits must stand in one of the findings it names. A number written as a word
 * before anything else is not read: the tool cannot tell what it counts. Pure.
 */

/** What a bullet names, and the size of the run it may compare that with. */
export interface NamedFacts {
  problems: number;
  mustFix: number;
  shouldFix: number;
  pages: number;
  /** all problems and all pages of the run: the second number of "3 of 12 pages" */
  allProblems: number;
  allPages: number;
  /** every text of the findings it names: where another number must stand */
  texts: readonly string[];
  /** other counts of the findings that no text holds */
  counts: readonly number[];
}

// "one" is not here: "one cause", "one page after the other" count nothing
const WORDS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const NUMBER = `(?<![\\p{L}\\d.,])(\\d{1,2}|${WORDS.join('|')})`;
/** Up to two words between the number and what it counts; a unit or a small word says that the number counts something else. */
const BETWEEN = '((?:\\s+(?!(?:of|the|in|on|at|to|and|or|per|with|for|by|px|ms|s|sec|seconds?|minutes?|kb|mb|times?)\\b)[\\p{L}-]+){0,2}?)';
const COUNTED = new RegExp(`(?:${NUMBER}\\s+of\\s+(?:the\\s+|all\\s+)?)?${NUMBER}${BETWEEN}\\s+(problems?|findings?|issues?|faults?|pages?|routes?)(?![\\p{L}-])`, 'giu');

const DIGITS = /(?<![\p{L}\d])\d+(?:[.,]\d+)*/gu;
const plain = (token: string): string => (/^\d{1,3}(?:,\d{3})+$/.test(token) ? token.replaceAll(',', '') : token);
const digitsIn = (text: string): string[] => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map(plain);

const valueOf = (word: string): number => (/^\d/.test(word) ? Number(word) : WORDS.indexOf(word.toLowerCase()) + 2);
const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** What the counted thing is, how many of it the bullet names and how many the run has. */
function countOf(between: string, noun: string, facts: NamedFacts): { named: number; all: number; said: string; allSaid: string } {
  if (/^(?:page|route)/i.test(noun)) return { named: facts.pages, all: facts.allPages, said: `findings on ${counted(facts.pages, 'page')}`, allSaid: counted(facts.allPages, 'page') };
  const allSaid = counted(facts.allProblems, 'problem');
  if (/\bmust[ -]fix\b/i.test(between)) return { named: facts.mustFix, all: facts.allProblems, said: counted(facts.mustFix, 'Must fix problem'), allSaid };
  if (/\bshould[ -]fix\b/i.test(between)) return { named: facts.shouldFix, all: facts.allProblems, said: counted(facts.shouldFix, 'Should fix problem'), allSaid };
  return { named: facts.problems, all: facts.allProblems, said: counted(facts.problems, 'problem'), allSaid };
}

/** What is wrong with the numbers of `text`, a line each. */
export function numberProblems(text: string, facts: NamedFacts): string[] {
  const problems: string[] = [];
  const rest = text.replace(COUNTED, (phrase: string, part: string | undefined, number: string, between: string, noun: string) => {
    const { named, all, said, allSaid } = countOf(between, noun, facts);
    if (valueOf(part ?? number) !== named) problems.push(`"${phrase}": this bullet names ${said}`);
    else if (part !== undefined && valueOf(number) !== all) problems.push(`"${phrase}": this run has ${allSaid}`);
    return ' ';
  });
  const known = new Set([...facts.texts.flatMap(digitsIn), ...facts.counts.map(String)]);
  for (const token of new Set((rest.match(DIGITS) ?? []).map(plain))) {
    if (!known.has(token)) problems.push(`"${token}" is in none of the findings this bullet names; write it as the finding does, or leave it out`);
  }
  return problems;
}
