import { join } from 'node:path';
import type { Command } from 'commander';
import { openerFor, type Io } from '../io';
import { setOutcome } from '../outcome';
import { resolveRunArg } from './run-ref';
import { guarded, type GlobalOptions } from './shared';

export interface ReportOptions extends GlobalOptions {
  print?: boolean;
}

export function ciIsSet(env: Io['env']): boolean {
  const ci = env.CI;
  return ci !== undefined && ci !== '' && ci !== '0' && ci.toLowerCase() !== 'false';
}

export async function runReport(runArg: string | undefined, options: ReportOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const run = await resolveRunArg(io, options, runArg, 'report.html');
    if (!run.ok) {
      io.err(`error: ${run.message}\n`);
      return 2;
    }

    const file = join(run.dir, 'report.html');
    const opener = openerFor(io.platform);
    setOutcome(io, 'report', { reportPath: file });
    if (options.print || ciIsSet(io.env) || !io.stdoutIsTTY || !opener) {
      io.out(`${file}\n`);
      return 0;
    }
    try {
      await io.open(file);
      setOutcome(io, 'report', { opened: true });
    } catch (e) {
      io.err(`warning: could not open the report (${(e as Error).message})\n`);
      io.out(`${file}\n`);
    }
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('report')
    .description('open the HTML report of a run (prints its path with --print, in CI, or when stdout is not a terminal)')
    .argument('[run]', 'a run directory, a run id, <name>, <name>/<id>, or "latest" (default)')
    .option('--print', 'print the report path instead of opening it')
    .action(async (run: string | undefined, _opts: ReportOptions, cmd: Command) => {
      setCode(await runReport(run, cmd.optsWithGlobals<ReportOptions>(), io));
    });
}
