import type { GivenFlag } from '../given-flags';
import type { Outcome } from '../outcome';
import { COMMAND_NEEDS, litOf } from './needs';
import { CALLS_A_MODEL, LOSING_IT_WIDENS } from './scope';
import type { HintContext, OptionInfo, Word } from './types';
import { ext, lit } from './words';

/**
 * Flags that two commands share by name and not by meaning, or that are an act of the command just run and not a setting of it: a
 * hint for another command never repeats them. Everything else both commands have is repeated, so a hint runs against the same
 * target, with the same consent and cost, as the command just run (`--base-url`, `--dev-server`, `--spec`, `--no-model`). A test
 * lists the options that two commands share, so a new shared name is classified before it is carried; and what a hinted command
 * lacks is decided in `scope.ts` and `next-steps-scope.test.ts`, which walks every hint with the real program.
 */
export const NOT_CARRIED_ACROSS: Readonly<Record<string, string>> = {
  '--json': 'it prints the result of the one command it is typed on, and no hint is printed with it, so a hint never has it to carry',
  '--ci': 'init: also write the workflow; run: run as the ci block of the config says',
  '--force': 'skills install: replace a changed skill file; report: write over a zip that is there',
  '--run-id': 'it files the one run it is typed on under a group name, and a hint for another command makes another run, which the person did not name',
  '--tag': 'run: which specs run; plan: only the specs to refresh, with --refresh; review: which routes are packed',
  '--limit': 'how many runs one listing shows; another listing is another question',
  '--route': 'history: one route of the trend; logs: a glob of passes',
  '--ingest': 'the file of one answer for one command: the other command would read a file that was not made for it',
  '--print': 'analyze: print the findings and write stats.json; report: print the path instead of opening it',
  '--max-pages': 'crawl: how many pages to visit; review: how many routes to pack',
  '--head': 'the head of one diff, set by the rule that runs the diff, from the one the person typed',
  '--crawl': 'routes: a switch to crawl as well; baseline: the address to crawl instead of the specs',
  '--project':
    'crawl: use the project\'s specs and sign-in for another address; baseline: write what a crawl of that address finds into the project\'s baseline, which asks for its own --project',
};

/** On the same command only this is not repeated: it asks for the template and nothing written, the opposite of what `init` offers. */
const NOT_CARRIED_SAME = new Set(['--print-config']);

/** The path of the command a hint names: `skills install` for a command with subcommands, else its first word. */
export function pathOfWords(words: readonly Word[], ctx: HintContext): string {
  const first = litOf(words[0]) ?? '';
  const second = litOf(words[1]);
  return second !== null && !second.startsWith('--') && ctx.options?.has(`${first} ${second}`) === true ? `${first} ${second}` : first;
}

/**
 * What `run`, `plan` and `baseline` need after a `--project` crawl of an address that is not the config's `baseURL`: they read the
 * config's address, so the hint names the crawled one with `--base-url`. Nothing to add for any other result or command; null (no
 * command) when the command has no `--base-url` to say it with, or is `baseline --crawl`, which would write the findings of another
 * address into the project's baseline and asks for its own `--project`, which a hint never carries.
 */
export function crawledAddress(words: readonly Word[], outcome: Outcome, ctx: HintContext): Word[] | null {
  const origin = 'crawledOrigin' in outcome ? outcome.crawledOrigin : null;
  if (origin === null || COMMAND_NEEDS[litOf(words[0]) ?? '']?.project !== true) return [];
  if (words.some((w) => litOf(w) === '--crawl')) return null;
  if (words.some((w) => litOf(w) === '--base-url')) return [];
  return ctx.options?.get(pathOfWords(words, ctx))?.has('--base-url') === true ? [lit('--base-url'), ext(origin, 'url')] : null;
}

/** A command that can call a model, offered after the person typed `--no-model` or `--ai off`, with no `--no-model` to say it again with. */
export function lacksNoModel(words: readonly Word[], ctx: HintContext): boolean {
  const refusals = ctx.given.filter((g) => g.flag === '--no-model' || (g.flag === '--ai' && g.value === 'off'));
  if (refusals.length === 0 || words.some((w) => litOf(w) === '--no-model')) return false;
  const path = pathOfWords(words, ctx);
  // a hinted command that has the flag that was typed carries it over; one that has not would lose it
  return CALLS_A_MODEL.has(path) && refusals.some((g) => ctx.options?.get(path)?.has(g.flag) !== true);
}

/** A command that would do more than the person agreed to, because an option they typed is one that it lacks (`LOSING_IT_WIDENS`). */
export function widensWithout(words: readonly Word[], ctx: HintContext): boolean {
  const path = pathOfWords(words, ctx);
  const options = ctx.options?.get(path);
  return options !== undefined && ctx.given.some((g) => `${g.flag} ${path}` in LOSING_IT_WIDENS && !options.has(g.flag) && !words.some((w) => litOf(w) === g.flag));
}

/** The path of the command that just ran: its name and, for `auth` and `skills`, the subcommand. */
function pathOfOutcome(outcome: Outcome): string {
  return 'sub' in outcome && ['auth', 'skills', 'spec', 'logs'].includes(outcome.command) ? `${outcome.command} ${outcome.sub}` : outcome.command;
}

function wordsOf(flag: string, value: GivenFlag['value'], info: OptionInfo): Word[] {
  if (value === true) return [lit(flag)];
  const values = typeof value === 'string' ? [value] : [...value];
  return values.flatMap((one) => [lit(flag), ext(one, info.arg ?? 'value')]);
}

/**
 * The flags of this command line that a hinted command repeats: each one the person typed that both the command just run and the
 * hinted one have, with the same shape (a switch on one and a value on the other is no match), and that the rule did not set. The
 * lists come from the real program's options, so nothing here names a flag a command may lack. On the very same command (a hint to run
 * it again with one more flag) every such flag is repeated; on another command, all but `NOT_CARRIED_ACROSS`.
 */
export function carriedFlags(words: readonly Word[], outcome: Outcome, ctx: HintContext): Word[] {
  const table = ctx.options;
  if (table === undefined) return [];
  const [from, to] = [pathOfOutcome(outcome), pathOfWords(words, ctx)];
  const [source, target] = [table.get(from), table.get(to)];
  if (source === undefined || target === undefined) return [];
  const extra: Word[] = [];
  for (const given of ctx.given) {
    const [here, there] = [source.get(given.flag), target.get(given.flag)];
    if (here === undefined || there === undefined || here.takesValue !== there.takesValue) continue;
    if (words.some((w) => litOf(w) === given.flag)) continue;
    if (from === to ? NOT_CARRIED_SAME.has(given.flag) : given.flag in NOT_CARRIED_ACROSS) continue;
    extra.push(...wordsOf(given.flag, given.value, there));
  }
  return extra;
}
