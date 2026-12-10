import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { loadConfig } from '@smokejumper/spec';
import { openerFor, type Io } from '../io';
import { guarded, type GlobalOptions } from './shared';

export interface ReportOptions extends GlobalOptions {
  print?: boolean;
}

async function runsWithFile(runsDir: string, file: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(runsDir);
  } catch {
    return [];
  }
  const ids: string[] = [];
  for (const name of names) {
    try {
      if ((await stat(join(runsDir, name, file))).isFile()) ids.push(name);
    } catch {
      // not a run directory
    }
  }
  return ids.sort().reverse();
}

export type RunLookup = { ok: true; runsDir: string; id: string } | { ok: false; message: string };

/**
 * The run a command works on: `idArg` is a run id, or `latest` (the default), which is the id in `<runsDir>/latest.txt`
 * and else the newest run. The runs directory is the config's `runsDir`, or `.smokejumper/runs` under the working
 * directory. A run counts when its directory holds `file` (`report.html` for `report`, `report.json` for `review`).
 */
export async function findRun(io: Io, options: GlobalOptions, idArg: string | undefined, file: string): Promise<RunLookup> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  const config = await loadConfig(cwd, options.config);
  const runsDir = config ? resolve(config.root, config.runsDir) : resolve(cwd, '.smokejumper/runs');
  const recent = await runsWithFile(runsDir, file);

  let id = idArg ?? 'latest';
  if (id === 'latest') {
    if (recent.length === 0) return { ok: false, message: `no runs found in ${runsDir}. Run smokejumper crawl or run first.` };
    try {
      id = (await readFile(join(runsDir, 'latest.txt'), 'utf8')).trim();
    } catch {
      id = recent[0] as string;
    }
  }
  if (!recent.includes(id)) {
    return { ok: false, message: `unknown run "${id}" in ${runsDir}. Most recent runs: ${recent.slice(0, 5).join(', ') || '(none)'}` };
  }
  return { ok: true, runsDir, id };
}

function ciIsSet(env: Io['env']): boolean {
  const ci = env.CI;
  return ci !== undefined && ci !== '' && ci !== '0' && ci.toLowerCase() !== 'false';
}

export async function runReport(idArg: string | undefined, options: ReportOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const run = await findRun(io, options, idArg, 'report.html');
    if (!run.ok) {
      io.err(`error: ${run.message}\n`);
      return 2;
    }

    const file = join(run.runsDir, run.id, 'report.html');
    const opener = openerFor(io.platform);
    if (options.print || ciIsSet(io.env) || !io.stdoutIsTTY || !opener) {
      io.out(`${file}\n`);
      return 0;
    }
    try {
      await io.open(file);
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
    .argument('[run-id]', 'a run id, or "latest" (default)')
    .option('--print', 'print the report path instead of opening it')
    .action(async (runId: string | undefined, _opts: ReportOptions, cmd: Command) => {
      setCode(await runReport(runId, cmd.optsWithGlobals<ReportOptions>(), io));
    });
}
