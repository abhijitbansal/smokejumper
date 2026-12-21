import type { GivenFlag } from '../given-flags';
import type { Outcome } from '../outcome';
import { litOf } from './needs';
import type { HintContext, OptionInfo, Word } from './types';
import { ext, lit } from './words';

/**
 * Flags that two commands share by name and not by meaning, or that name this command line's own job: a hint for another command
 * never repeats them. Everything else both commands have is repeated, so a hint runs against the same target as the command just
 * run (`--base-url`, `--dev-server`, `--project`, `--spec`). A test lists the options that two commands share, so a new shared name
 * is classified before it is carried.
 */
export const NOT_CARRIED_ACROSS: Readonly<Record<string, string>> = {
  '--json': 'the output of that one command; no hint is printed with it',
  '--no-model': 'run: never call the model; plan: write skeleton specs',
  '--run-id': 'a run: the group of that run; plan: only a pack run',
  '--tag': 'run: which specs run; plan: only with --refresh; review: which routes are packed',
  '--limit': 'how many runs one listing shows',
  '--route': 'history: one route of the trend; logs: a glob of passes',
  '--ingest': 'the file of one answer for one command',
  '--print': 'analyze: print the findings; report: print the path',
  '--max-pages': 'crawl: pages to visit; review: routes to pack',
  '--head': 'the head of one diff, set by the rule that runs the diff',
  '--crawl': 'routes: a switch to crawl as well; baseline: the address to crawl instead of the specs',
};

/** On the same command only this is not repeated: it asks for the template and nothing written, the opposite of what `init` offers. */
const NOT_CARRIED_SAME = new Set(['--print-config']);

/** The path of the command a hint names: `skills install` for a command with subcommands, else its first word. */
export function pathOfWords(words: readonly Word[], ctx: HintContext): string {
  const first = litOf(words[0]) ?? '';
  const second = litOf(words[1]);
  return second !== null && !second.startsWith('--') && ctx.options?.has(`${first} ${second}`) === true ? `${first} ${second}` : first;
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
