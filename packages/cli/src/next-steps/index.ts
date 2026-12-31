import type { CommandName, Outcome } from '../outcome';
import { carriedFlags, crawledAddress, lacksNoModel, pathOfWords, widensWithout } from './carry';
import { takesGlobal } from './globals';
import { isUsable, litOf, repeatsCommand } from './needs';
import type { Rule, RuleTable } from './rule';
import { ANALYZE_RULES, COMPARE_RULES, HISTORY_RULES, IMPACT_RULES, REVIEW_RULES, ROUTES_RULES, RUNS_RULES } from './rules-read';
import { BASELINE_RULES, RUN_RULES } from './rules-run';
import { AUTH_RULES, INIT_RULES, PLAN_RULES, SKILLS_RULES, SPEC_RULES } from './rules-setup';
import type { Hint, HintContext, Word } from './types';
import { ext, renderCommand } from './words';

export type { Hint, HintContext } from './types';
export { hintText } from './types';

/** At most this many hints follow a command: one next step is followed, and a list of them is a choice to make. */
export const MAX_HINTS = 1;

/** The one table of next steps: each command's rules, most useful first. A command with no rows must be named in `SILENT`. */
export const RULES: RuleTable = {
  init: INIT_RULES,
  auth: AUTH_RULES,
  // `run` and `crawl` share their rows: the outcome says which of the two it was
  crawl: RUN_RULES as readonly Rule<'crawl'>[],
  impact: IMPACT_RULES,
  routes: ROUTES_RULES,
  run: RUN_RULES as readonly Rule<'run'>[],
  ci: [],
  baseline: BASELINE_RULES,
  ignore: [],
  report: [],
  runs: RUNS_RULES,
  logs: [],
  review: REVIEW_RULES,
  analyze: ANALYZE_RULES,
  compare: COMPARE_RULES,
  history: HISTORY_RULES,
  plan: PLAN_RULES,
  spec: SPEC_RULES,
  comment: [],
  skills: SKILLS_RULES,
};

/** The commands that say nothing, each with the reason. A test walks the real program: a command is in `RULES` with a row, or here. */
export const SILENT: Readonly<Partial<Record<CommandName, string>>> = {
  report: 'it opens the page that holds every next step (the findings, their fixes, the comparison); a line after it would repeat the page',
  ignore: 'it says itself what it wrote and that the file is to be committed; what changes shows in the next run',
  logs: 'it only reads the tool\'s own log; there is no state to move on from',
  ci: 'it is the job of a pull request, where no hint is printed, and each run in it says where its report is',
  comment: 'it runs in CI, where no hint is printed, and what it does ends at the pull request',
};

/**
 * The words of a hint with what the person typed that it needs to mean the same: the flags of this run that the hinted command also
 * has (`carriedFlags`), and `--cwd` and `--config`, so it runs against the same target, folder and config.
 */
function carried(words: readonly Word[], outcome: Outcome, ctx: HintContext): Word[] {
  const extra: Word[] = carriedFlags(words, outcome, ctx);
  const has = (flag: string): boolean => words.some((w) => litOf(w) === flag);
  const path = pathOfWords(words, ctx);
  if (ctx.cwd !== undefined && !has('--cwd') && takesGlobal(path, '--cwd')) extra.push({ lit: '--cwd' }, ext(ctx.cwd, 'dir'));
  if (ctx.config !== undefined && !has('--config') && takesGlobal(path, '--config')) extra.push({ lit: '--config' }, ext(ctx.config, 'file'));
  return [...words, ...extra];
}

function hintOf(rule: Rule<CommandName>, outcome: Outcome, ctx: HintContext): Hint | null {
  const made = rule.command?.(outcome as never, ctx);
  if (made !== undefined && (!isUsable(made, outcome, ctx) || repeatsCommand(made, outcome, ctx))) return null;
  const reason = rule.reason(outcome as never, ctx);
  if (made === undefined) return { reason, command: null };
  // a command that would make the person's consent or address mean something else is not offered; the reason still is
  const toward = crawledAddress(made, outcome, ctx);
  if (toward === null || lacksNoModel(made, ctx) || widensWithout(made, ctx)) return { reason, command: null };
  return { reason, command: renderCommand(ctx.prefix, carried([...made, ...toward], outcome, ctx), ctx.platform) };
}

/** The rows that fired for this result, in table order, before the cut to `MAX_HINTS` and the removal of a repeated command. */
export function firedRules(outcome: Outcome, ctx: HintContext): Array<{ id: string; hint: Hint }> {
  const fired: Array<{ id: string; hint: Hint }> = [];
  for (const rule of RULES[outcome.command] as readonly Rule<CommandName>[]) {
    if (!rule.when(outcome as never, ctx)) continue;
    const hint = hintOf(rule, outcome, ctx);
    if (hint !== null) fired.push({ id: rule.id, hint });
  }
  return fired;
}

/**
 * What to do next, for a person who just ran `outcome.command`: at most one hint, a reason and a command to paste. None in CI,
 * with `--json` or `--quiet`, or after a usage error (exit 2), where the message already names the fix. Pure: the context holds
 * everything it reads of the machine. A command that cannot work here (no config: no `run`; no git: no `--changed`; another site's
 * crawl: nothing that needs a project) is never offered, and neither is the command that was just run.
 */
export function nextSteps(outcome: Outcome, ctx: HintContext): Hint[] {
  if (ctx.ci || ctx.json || ctx.quiet || outcome.code === 2) return [];
  const seen = new Set<string>();
  const hints: Hint[] = [];
  for (const { hint } of firedRules(outcome, ctx)) {
    if (hint.command !== null && seen.has(hint.command)) continue;
    if (hint.command !== null) seen.add(hint.command);
    hints.push(hint);
    if (hints.length === MAX_HINTS) break;
  }
  return hints;
}
