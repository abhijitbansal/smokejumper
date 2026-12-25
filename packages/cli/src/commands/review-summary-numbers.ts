/**
 * The numbers in a bullet of the summary (D541). A reader believes a number, so "four problems" and "5 pages" must be what
 * the bullet names, and any other number in digits must stand in one of the findings it names. A number written as a word
 * before anything else is not read: the tool cannot tell what it counts. Pure.
 */

/** How many the bullet names and how many the run has. More than one number where the report itself counts in two ways; the first is said. */
export interface Counted {
  named: readonly number[];
  all: readonly number[];
}

export interface NamedFacts {
  problem: Counted;
  must: Counted;
  should: Counted;
  page: Counted;
  /** every text of the findings it names: where another number must stand */
  texts: readonly string[];
  /** other counts of the findings that no text holds */
  counts: readonly number[];
}

const WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, dozen: 12, hundred: 100, thousand: 1000,
};
const START = '(?<![\\p{L}\\d.,/])';
const NUMBER = `(\\d{1,3}(?:,\\d{3})+|\\d+|${Object.keys(WORDS).join('|')})(?![\\p{L}\\d])`;
const OWNER = '(?:(?:the|all|its|these|those)\\s+)*';
const PART = `(?:${NUMBER}\\s*(?:\\/|\\s(?:out\\s+)?of\\s)\\s*${OWNER})?`;
/** What makes the number one of the run and not of the bullet: "none of the 12 pages", "the other 10 pages". */
const REST = '(?:(none\\s+of)\\s+(?:the\\s+)?|(other|remaining)\\s+)?';
// a small word, a unit or a verb between them says that the number counts something else: "two forms have issues"
const NOT_BETWEEN =
  'of|the|in|on|at|to|and|or|per|with|without|for|by|from|that|which|px|ms|s|sec|seconds?|minutes?|kb|mb|times?|have|has|had|are|is|was|were|causes?|shows?|opens?|leads?|breaks?|gives?|needs?|hides?|covers?|makes?|miss|misses|shares?';
const BETWEEN = `((?:\\s+(?!(?:${NOT_BETWEEN})(?![\\p{L}-]))[\\p{L}"“”/-]+){0,4}?)`;
const COUNTED = new RegExp(`${START}${REST}${PART}${NUMBER}(?:\\s+of\\s+(?:the|its|these|those)(?=\\s))?${BETWEEN}\\s+(problem|finding|issue|fault|page|route)(s?)(?![\\p{L}-])`, 'giu');

const DIGITS = /(?<![\p{L}\d])\d+(?:[.,]\d+)*/gu;
const plain = (token: string): string => (/^\d{1,3}(?:,\d{3})+$/.test(token) ? token.replaceAll(',', '') : token);
const digitsIn = (text: string): string[] => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map(plain);
const valueOf = (word: string): number => WORDS[word.toLowerCase()] ?? Number(plain(word));
const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

interface Unit {
  kind: 'problem' | 'must' | 'should' | 'page';
  name: string;
}

function unitOf(between: string, noun: string): Unit {
  if (/^(?:page|route)$/i.test(noun)) return { kind: 'page', name: 'page' };
  if (/\bmust[ -]fix\b/i.test(between)) return { kind: 'must', name: 'Must fix problem' };
  if (/\bshould[ -]fix\b/i.test(between)) return { kind: 'should', name: 'Should fix problem' };
  return { kind: 'problem', name: 'problem' };
}

/** A count that stands alone: it is right by itself, or with the others of its unit when they are parts ("2 layout problems and 1 of wording"). */
interface Alone {
  phrase: string;
  value: number;
  unit: Unit;
}

function aloneProblems(alone: readonly Alone[], facts: NamedFacts): string[] {
  return alone.flatMap(({ phrase, value, unit }) => {
    const { named } = facts[unit.kind];
    const sum = alone.filter((other) => other.unit.kind === unit.kind).reduce((total, other) => total + other.value, 0);
    // "one page after the other" counts nothing, so a "one" by itself is never wrong; it only adds to a sum
    if (named.includes(value) || named.includes(sum) || /^one\b/i.test(phrase)) return [];
    const said = counted(named[0] ?? 0, unit.name);
    return [`"${phrase}": this bullet names ${unit.kind === 'page' ? `findings on ${said}` : said}`];
  });
}

/** What is wrong with the numbers of `text`, a line each. */
export function numberProblems(text: string, facts: NamedFacts): string[] {
  const known = new Set([...facts.texts.flatMap(digitsIn), ...facts.counts.map(String)]);
  const problems: string[] = [];
  const alone: Alone[] = [];
  const rest = text.replace(COUNTED, (phrase: string, none: string | undefined, other: string | undefined, part: string | undefined, number: string, between: string, noun: string, plural: string) => {
    const value = valueOf(number);
    // "a 404 page" and "404 pages" speak of a status, not of a count
    const isStatus = value >= 400 && value <= 599 && known.has(String(value)) && /^(?:page|route)$/i.test(noun);
    if ((plural === '' && value !== 1) || isStatus) return phrase;
    const unit = unitOf(between, noun);
    const { named, all } = facts[unit.kind];
    if (other !== undefined) {
      const left = (all[0] ?? 0) - (named[0] ?? 0);
      if (value !== left) problems.push(`"${phrase}": this run has ${left} other ${unit.name}${left === 1 ? '' : 's'}`);
    } else if (part === undefined && none === undefined) {
      alone.push({ phrase, value, unit });
    } else if (part !== undefined && !named.includes(valueOf(part))) {
      problems.push(...aloneProblems([{ phrase: ` ${phrase}`, value: valueOf(part), unit }], facts).map((line) => line.replace('" ', '"')));
    } else if (!all.includes(value)) {
      problems.push(`"${phrase}": this run has ${counted(all[0] ?? 0, unit.name)}`);
    }
    return ' ';
  });
  problems.push(...aloneProblems(alone, facts));
  for (const token of new Set((rest.match(DIGITS) ?? []).map(plain))) {
    if (!known.has(token)) problems.push(`"${token}" is in none of the findings this bullet names; write it as the finding does, or leave it out`);
  }
  return problems;
}
