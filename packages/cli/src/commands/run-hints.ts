import type { Report } from '@smokejumper/core';
import type { ReportExtras } from '@smokejumper/report';
import { compareFacts } from '../compare/line';
import { hintsFor } from '../next-steps/emit';
import type { Given, Hint } from '../next-steps/types';
import { finishOutcome, type RunHintFacts } from '../outcome';
import type { ExecuteArgs } from './shared';

/** What a hint needs of a run besides its verdict: how it was made, the earlier run, and what stopped it. */
export function runHintFacts(args: ExecuteArgs, report: Report, extras: ReportExtras): RunHintFacts {
  return {
    via: args.mode,
    // the page a crawl started at, not its origin: a hint that crawls or baselines again starts where the person did (H5)
    url: args.crawl?.startURL ?? args.baseURL,
    crawledOrigin: args.projectOrigin !== undefined && args.anonymous !== true ? args.baseURL : null,
    ...compareFacts(extras.compare),
    skippedPasses: report.pages.filter((p) => p.skipped !== undefined).length,
    budgetExhausted: report.summary.budgetExhausted,
    baselined: report.summary.baseline,
    flowsSkipped: report.summary.flows.skipped,
  };
}

/** What the person typed, from the command line when `runCli` recorded it, else from the options the run was given. */
function givenOf(args: ExecuteArgs): Given {
  return (
    args.io.invocation?.given ?? {
      flags: args.flags ?? [],
      json: args.opts.json === true,
      quiet: args.opts.quiet === true,
      ...(args.opts.cwd === undefined ? {} : { cwd: args.opts.cwd }),
      ...(args.opts.config === undefined ? {} : { config: args.opts.config }),
    }
  );
}

/**
 * The next steps of a run that made a report, for `summary` and the box to print before `report:`. Marks the command as having shown
 * them, so `runCli` prints nothing more after it. Nothing when the io carries no invocation (a hand-built io of a test reads none).
 */
export async function runNextSteps(args: ExecuteArgs, exitCode: number): Promise<Hint[]> {
  const invocation = args.io.invocation;
  if (invocation === undefined) return [];
  invocation.hintsShown = true;
  return hintsFor(args.io, finishOutcome(invocation, args.mode, exitCode), givenOf(args));
}
