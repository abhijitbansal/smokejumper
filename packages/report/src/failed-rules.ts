/** The statements a model judged as failed, as `summary.md` and the first screen of the report name them (D473). Advisory. */
import type { Report } from '@smokejumper/core';
import { visible } from './html/shown';

export interface FailedRule {
  route: string;
  statement: string;
}

type Judged = Pick<Report['judgments'][number], 'route' | 'invariant' | 'verdict'>;

/** Each statement judged as failed on a route once, in the order they were judged. */
export function failedRules(judgments: readonly Judged[]): FailedRule[] {
  const failed = judgments.filter((j) => j.verdict === 'fail');
  const once = new Map(failed.map((j) => [`${j.route}\u0000${j.invariant}`, { route: j.route, statement: j.invariant }]));
  return [...once.values()];
}

/** How many statements a place names, and the most characters of each that it writes; a cut one ends with `…`. */
export interface NamedRulesLimits {
  most: number;
  chars: number;
}

const cut = (text: string, most: number): string => {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length > most ? `${chars.slice(0, most - 1).join('')}…` : chars.join('');
};

/**
 * The first of them as one line, each written with `write`, and how many more there are. A character that reorders or hides
 * text is a code here as everywhere in the report (`visible`), before the cut counts it.
 */
export function namedRules(rules: readonly FailedRule[], { most, chars }: NamedRulesLimits, write: (text: string) => string): string {
  const named = rules.slice(0, most).map((r) => `“${write(cut(visible(r.statement), chars))}” (${write(visible(r.route))})`);
  const more = rules.length - named.length;
  return `${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}
