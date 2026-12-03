import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { loadConfig } from '@smokejumper/spec';
import { openerFor, type Io } from '../io';
import { guarded, type GlobalOptions } from './shared';

export interface ReportOptions extends GlobalOptions {
  print?: boolean;
}

async function runsWithReports(runsDir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(runsDir);
  } catch {
    return [];
  }
  const ids: string[] = [];
  for (const name of names) {
    try {
      if ((await stat(join(runsDir, name, 'report.html'))).isFile()) ids.push(name);
    } catch {
      // not a run directory
    }
  }
  return ids.sort().reverse();
}

function ciIsSet(env: Io['env']): boolean {
  const ci = env.CI;
  return ci !== undefined && ci !== '' && ci !== '0' && ci.toLowerCase() !== 'false';
}

export async function runReport(idArg: string | undefined, options: ReportOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const cwd = resolve(io.cwd, options.cwd ?? '.');
    const config = await loadConfig(cwd, options.config);
    const runsDir = config ? resolve(config.root, config.runsDir) : resolve(cwd, '.smokejumper/runs');
    const recent = await runsWithReports(runsDir);

    let id = idArg ?? 'latest';
    if (id === 'latest') {
      if (recent.length === 0) {
        io.err(`error: no runs found in ${runsDir}. Run smokejumper crawl or run first.\n`);
        return 2;
      }
      try {
        id = (await readFile(join(runsDir, 'latest.txt'), 'utf8')).trim();
      } catch {
        id = recent[0] as string;
      }
    }
    if (!recent.includes(id)) {
      io.err(`error: unknown run "${id}" in ${runsDir}. Most recent runs: ${recent.slice(0, 5).join(', ') || '(none)'}\n`);
      return 2;
    }

    const file = join(runsDir, id, 'report.html');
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
