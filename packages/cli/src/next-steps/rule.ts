import type { CommandName, Outcome } from '../outcome';
import type { HintContext, Word } from './types';
import { ext, lit } from './words';

/** The outcome of one command (or of the commands a rule list is shared by). */
export type OutcomeOf<K extends CommandName> = Extract<Outcome, { command: K }>;

/**
 * One row of the table of next steps. `when` says whether it applies to this result; `reason` is a short sentence with no text from a
 * page, a file or a diff (a number is fine); `command` is the words to paste, or absent for a step that has no command to run
 * (an AI review sends pages to a model, which is the person's call, so its hint holds none). A `command` that returns `undefined` is
 * that case too: the rule applies and its reason is worth saying, but no command would repeat the scope and consent of what the person did.
 */
export interface Rule<K extends CommandName> {
  /** names the row in a test and in the report; unique in the table */
  id: string;
  when(outcome: OutcomeOf<K>, ctx: HintContext): boolean;
  reason(outcome: OutcomeOf<K>, ctx: HintContext): string;
  command?(outcome: OutcomeOf<K>, ctx: HintContext): readonly Word[] | undefined;
}

/** The rules of each command, in the order of their usefulness: the first one that applies is the first hint. */
export type RuleTable = { [K in CommandName]: readonly Rule<K>[] };

/** Words from literals (a plain string) and words already made. */
export const words = (...parts: ReadonlyArray<string | Word>): Word[] => parts.map((part) => (typeof part === 'string' ? lit(part) : part));

/**
 * `<command> <run>` for the run that was worked on, so that it never means the latest run instead; none when the run is not one the
 * commands find by name (a folder outside the runs directory has no reference).
 */
export const runWords = (runRef: string | null, ...head: string[]): Word[] | undefined => (runRef === null ? undefined : [...words(...head), ext(runRef, 'run')]);

export const plural =(n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The person typed this flag (a hint does not offer what they just did). */
export const gave = (ctx: HintContext, flag: string): boolean => ctx.given.some((g) => g.flag === flag);

/** What the person typed after a flag, when it was a text. */
export function givenValue(ctx: HintContext, flag: string): string | undefined {
  const found = ctx.given.find((g) => g.flag === flag)?.value;
  return typeof found === 'string' ? found : undefined;
}
