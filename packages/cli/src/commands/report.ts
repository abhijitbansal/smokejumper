import { join } from 'node:path';
import type { Command } from 'commander';
import { ciIsSet } from '../env';
import { openerFor, type Io } from '../io';
import { runLiveReport } from '../live/command';
import { setOutcome } from '../outcome';
import { warnLine } from '../error-text';
import { plainLine } from '../text';
import { runReportZip } from './report-zip';
import { resolveRunArg } from './run-ref';
import { guarded, type GlobalOptions } from './shared';

export interface ReportOptions extends GlobalOptions {
  print?: boolean;
  live?: boolean;
  zip?: string | true;
  force?: boolean;
  withTraces?: boolean;
  json?: boolean;
}

/** What is wrong with the flags of `report` together, or null. */
function flagProblem(options: ReportOptions): string | null {
  if (options.zip === undefined) {
    const alone = [['--force', options.force], ['--with-traces', options.withTraces], ['--json', options.json]].find(([, given]) => given === true);
    return alone === undefined ? null : `${String(alone[0])} works only with --zip`;
  }
  if (options.print) return '--print and --zip cannot go together: --zip prints the path of the zip';
  if (options.zip === true || options.zip.toLowerCase().endsWith('.zip')) return null;
  const given = plainLine(options.zip);
  return `--zip takes a file that ends in .zip, got "${given}"; to name the run, write it first: smokejumper report ${given} --zip`;
}

export async function runReport(runArg: string | undefined, options: ReportOptions, io: Io): Promise<number> {
  // `--live` serves the report instead of opening the file; it says itself which other flags it cannot go with
  if (options.live) return runLiveReport(runArg, options, io);
  return guarded(io, options, async () => {
    const problem = flagProblem(options);
    if (problem !== null) {
      io.err(`error: ${problem}\n`);
      return 2;
    }
    const run = await resolveRunArg(io, options, runArg, 'report.html');
    if (!run.ok) {
      io.err(`error: ${run.message}\n`);
      return 2;
    }

    const file = join(run.dir, 'report.html');
    const opener = openerFor(io.platform);
    setOutcome(io, 'report', { reportPath: file });
    if (options.zip !== undefined) return runReportZip(run, { ...options, zip: options.zip }, io);
    if (options.print || ciIsSet(io.env) || !io.stdoutIsTTY || !opener) {
      io.out(`${file}\n`);
      return 0;
    }
    try {
      await io.open(file);
      setOutcome(io, 'report', { opened: true });
    } catch (e) {
      warnLine(io, `could not open the report (${(e as Error).message})`);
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
    .option('--live', 'serve the report on this computer until Ctrl-C, with a Save button that writes smokejumper/ignore.json')
    .option('--zip [file]', 'write one zip of the run to send, without browser traces (default: smokejumper-<run id>.zip here)')
    .option('--force', 'with --zip: write over a file that is there')
    .option('--with-traces', 'with --zip: add the browser traces, which hold the sign-in of the test session')
    .option('--json', 'with --zip: print { file, bytes, files, leftOut }')
    .action(async (run: string | undefined, _opts: ReportOptions, cmd: Command) => {
      setCode(await runReport(run, cmd.optsWithGlobals<ReportOptions>(), io));
    });
}
