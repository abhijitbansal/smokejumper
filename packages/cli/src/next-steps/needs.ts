import type { Outcome } from '../outcome';
import type { HintContext, Word } from './types';

/** What a command needs to be worth offering: a config file for the folder, a git repository, a project (not another site's crawl). */
export interface Needs {
  config?: true;
  git?: true;
  project?: true;
}

/** By the first word of a command. A command that is not here runs anywhere, with no config and against any run folder (`report`, `runs`, `crawl <url>`, `init`, `skills`, `logs`). */
export const COMMAND_NEEDS: Readonly<Record<string, Needs>> = {
  run: { config: true, project: true },
  baseline: { config: true, project: true },
  plan: { config: true, project: true },
  impact: { config: true, git: true },
  routes: { config: true },
  auth: { config: true },
  spec: { config: true },
};

/** The literal text of a word, or null for a value or a placeholder. */
export const litOf = (word: Word | undefined): string | null => (word !== undefined && 'lit' in word ? word.lit : null);

/** Whether the command can work here: its own needs, and `--changed` needs git too. */
export function isUsable(words: readonly Word[], outcome: Outcome, ctx: HintContext): boolean {
  const needs = COMMAND_NEEDS[litOf(words[0]) ?? ''] ?? {};
  const anonymous = 'anonymous' in outcome && outcome.anonymous;
  const git = needs.git === true || words.some((w) => litOf(w) === '--changed');
  if (needs.config === true && !ctx.hasConfig) return false;
  if (needs.project === true && anonymous) return false;
  return !(git && !ctx.hasGit);
}

/** The command the person just ran, with no new flag: a hint never offers what was just done. */
export function repeatsCommand(words: readonly Word[], outcome: Outcome, ctx: HintContext): boolean {
  if (litOf(words[0]) !== outcome.command) return false;
  const sub = 'sub' in outcome ? outcome.sub : null;
  const second = litOf(words[1]);
  if (sub !== null && second !== null && !second.startsWith('--') && second !== sub) return false;
  const flags = words.map(litOf).filter((text): text is string => text !== null && text.startsWith('--'));
  return flags.every((flag) => ctx.given.some((g) => g.flag === flag));
}
