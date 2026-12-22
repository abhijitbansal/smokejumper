import type { Command } from 'commander';
import { redactText } from '@smokejumper/core';
import { collectExclude, EXCLUDE_OPTION } from '../exclude';
import { givenFlags, type GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { prepareCrawl } from './crawl';
import { prepareRun } from './run';
import { withSession } from '../session';
import { recordBaseline, type GlobalOptions } from './shared';

export interface BaselineOptions extends GlobalOptions {
  spec?: string;
  crawl?: string;
  baseUrl?: string;
  devServer?: boolean;
  prune?: boolean;
  /** with --crawl: apply the project's specs, auth and baseline to a URL that is not the config baseURL */
  project?: boolean;
  /** file the run under `<runsDir>/<name>/` (also SMOKEJUMPER_RUN_ID) */
  runId?: string;
  /** path globs of pages to leave out, added to the config's (repeatable, D412) */
  exclude?: string[];
}

/** An error for a flag combination that makes no sense, or null when the flags agree. */
function flagConflict(options: BaselineOptions): string | null {
  if (options.crawl !== undefined && options.baseUrl !== undefined) {
    return '--base-url does not apply with --crawl: the crawl URL is the base';
  }
  if (options.project === true && options.crawl === undefined) {
    return '--project only applies together with --crawl';
  }
  // --spec is ignored with --crawl, so it narrows nothing there
  if (options.prune === true && options.spec !== undefined && options.crawl === undefined) {
    return '--prune needs a complete run: leave out --spec';
  }
  return null;
}

export async function runBaseline(options: BaselineOptions, io: Io, flags?: readonly GivenFlag[]): Promise<number> {
  return withSession(
    io,
    options,
    'baseline',
    async (session) => {
      const conflict = flagConflict(options);
      if (conflict !== null) {
        session.io.err(`error: ${conflict}\n`);
        return 2;
      }
      const prepared = options.crawl !== undefined
        ? await prepareCrawl(options.crawl, options, session.io, session, flags)
        : await prepareRun(options, session.io, session, flags);
      if (typeof prepared === 'number') return prepared;
      // an anonymous crawl is of another site, sees none of the specs' suppressions or sign-in state, and fingerprints do
      // not name the origin: recording it would hide this project's own findings later (D213)
      if (prepared.anonymous === true) {
        session.io.err(
          `error: baseline --crawl ${redactText(prepared.baseURL)} would record another site's findings in ${prepared.config.baseline.file}: the config's baseURL is ${redactText(prepared.projectOrigin ?? '')}. Pass --project to record them anyway\n`,
        );
        return 2;
      }
      return recordBaseline(prepared, { prune: options.prune === true });
    },
    flags === undefined ? {} : { given: flags },
  );
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('baseline')
    .description('record the current findings so that later runs fail only on new ones')
    .option('--spec <glob>', 'only specs whose id or file matches this glob; the other routes keep their entries')
    .option('--crawl <url>', 'record what a crawl of this URL finds instead of running the specs')
    .option('--project', "with --crawl: use the project's specs, auth and baseline even when the URL is not the config baseURL")
    .option('--base-url <url>', 'override baseURL from the config')
    .option('--dev-server', 'the target is a dev server: duplicate requests do not gate, the perf audits that measure the build are skipped, and the security check does not ask for a CSP or HSTS, a slow page or request only warns')
    .option('--prune', 'also drop the entries of routes this run did not visit (a complete run only: not with --spec)')
    .option('--run-id <name>', 'file this run under <runsDir>/<name>/, a named group of runs (also SMOKEJUMPER_RUN_ID)')
    .option(...EXCLUDE_OPTION, collectExclude)
    .action(async (_opts: BaselineOptions, cmd: Command) => {
      setCode(await runBaseline(cmd.optsWithGlobals<BaselineOptions>(), io, givenFlags(cmd)));
    });
}
