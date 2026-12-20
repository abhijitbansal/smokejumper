import { Command, CommanderError } from 'commander';
import { register as registerAnalyze } from './commands/analyze';
import { register as registerAuth } from './commands/auth';
import { register as registerBaseline } from './commands/baseline';
import { register as registerComment } from './commands/comment';
import { register as registerCrawl } from './commands/crawl';
import { register as registerImpact } from './commands/impact';
import { register as registerInit } from './commands/init';
import { register as registerLogs } from './commands/logs';
import { register as registerPlan } from './commands/plan';
import { register as registerReport } from './commands/report';
import { register as registerReview } from './commands/review';
import { register as registerRoutes } from './commands/routes';
import { register as registerRun } from './commands/run';
import { register as registerRuns } from './commands/runs';
import { register as registerSkills } from './commands/skills';
import { register as registerSpec } from './commands/spec';
import type { Io } from './io';
import { cliVersion } from './version';

export function buildProgram(io: Io, setCode: (code: number) => void): Command {
  const program = new Command('smokejumper')
    .description('QA agent for web apps: crawl or spec-run an app and gate on code checks')
    .version(cliVersion())
    .option('--config <file>', 'path to the config file (default: smokejumper.config.* in --cwd)')
    .option('--cwd <dir>', 'working directory (default: the current directory)')
    .option('--quiet', 'print only the verdict and the report path')
    .option('--verbose', 'print warnings and stack traces')
    .exitOverride()
    .configureOutput({ writeOut: (s) => io.out(s), writeErr: (s) => io.err(s) });
  registerInit(program, io, setCode);
  registerAuth(program, io, setCode);
  registerCrawl(program, io, setCode);
  registerImpact(program, io, setCode);
  registerRoutes(program, io, setCode);
  registerRun(program, io, setCode);
  registerBaseline(program, io, setCode);
  registerReport(program, io, setCode);
  registerRuns(program, io, setCode);
  registerLogs(program, io, setCode);
  registerReview(program, io, setCode);
  registerAnalyze(program, io, setCode);
  registerPlan(program, io, setCode);
  registerSpec(program, io, setCode);
  registerComment(program, io, setCode);
  registerSkills(program, io, setCode);
  return program;
}

function flagsOf(cmd: Command): string[] {
  return cmd.options.map((o) => o.flags);
}

/** Subcommand names in registration order, without Commander's implicit `help`. */
function commandNames(cmd: Command): string {
  return cmd.commands.map((c) => c.name()).join(', ');
}

/** The deepest command the arguments name, walking down one level per word that names a subcommand; the program when none does. */
function deepestNamed(program: Command, argv: string[]): Command {
  let cmd = program;
  for (const arg of argv) {
    const next = cmd.commands.find((c) => c.name() === arg);
    if (next !== undefined) cmd = next;
  }
  return cmd;
}

/** The words after `smokejumper` that reach `cmd`: `skills install`. */
function commandPath(program: Command, cmd: Command): string {
  const names: string[] = [];
  for (let at: Command | null = cmd; at !== null && at !== program; at = at.parent) names.unshift(at.name());
  return names.join(' ');
}

export async function runCli(argv: string[], io: Io): Promise<number> {
  let code = 0;
  const program = buildProgram(io, (c) => {
    code = c;
  });
  try {
    await program.parseAsync(argv, { from: 'user' });
    return code;
  } catch (e) {
    if (!(e instanceof CommanderError)) throw e;
    if (e.code === 'commander.helpDisplayed' || e.code === 'commander.version' || e.code === 'commander.help') return 0;
    const cmd = deepestNamed(program, argv);
    if (cmd === program) {
      io.err(`accepted options: ${flagsOf(program).join(', ')}\n`);
      io.err(`accepted commands: ${commandNames(program)}\n`);
      return 2;
    }
    const path = commandPath(program, cmd);
    io.err(`accepted options for ${path}: ${[...flagsOf(cmd), ...flagsOf(program)].join(', ')}\n`);
    if (cmd.commands.length > 0) io.err(`accepted commands for ${path}: ${commandNames(cmd)}\n`);
    return 2;
  }
}
