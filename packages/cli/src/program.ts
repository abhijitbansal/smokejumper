import { Command, CommanderError } from 'commander';
import { register as registerAnalyze } from './commands/analyze';
import { register as registerAuth } from './commands/auth';
import { register as registerCi } from './commands/ci';
import { register as registerBaseline } from './commands/baseline';
import { register as registerComment } from './commands/comment';
import { register as registerCompare } from './commands/compare';
import { register as registerHistory } from './commands/history';
import { register as registerIgnore } from './commands/ignore';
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
import { givenFlags } from './given-flags';
import type { Io } from './io';
import { hintsFor } from './next-steps/emit';
import { optionTableOf } from './next-steps/options';
import { nextLines } from './next-steps/print';
import { type CommandName, finishOutcome, type Invocation, newInvocation } from './outcome';
import { scrubberFor, type Scrub } from './provenance/known-secrets';
import { cliVersion } from './version';

export function buildProgram(io: Io, setCode: (code: number) => void): Command {
  const program = new Command('smokejumper')
    .description('QA agent for web apps: crawl or spec-run an app and gate on code checks')
    .version(cliVersion())
    .option('--config <file>', 'path to the config file, .yaml or .yml (default: smokejumper.config.yaml or .yml in --cwd, or in a folder above it, up to the one with .git)')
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
  registerCi(program, io, setCode);
  registerBaseline(program, io, setCode);
  registerIgnore(program, io, setCode);
  registerReport(program, io, setCode);
  registerRuns(program, io, setCode);
  registerLogs(program, io, setCode);
  registerReview(program, io, setCode);
  registerAnalyze(program, io, setCode);
  registerCompare(program, io, setCode);
  registerHistory(program, io, setCode);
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

/**
 * Says, once the action of a command has returned, which command it was: the first word of its path is the command, the second
 * (`auth login`, `logs show`) is its subcommand. Nothing is recorded for a usage error: no action ran. Before the action runs it
 * also records what the person typed, which a next-step hint needs (`--json`, `--quiet`, `--cwd`, `--config`, the flags).
 */
function recordRan(program: Command, ran: { path: string[] | undefined }, invocation: Invocation): void {
  program.hook('preAction', (_program, action) => {
    const typed = action.optsWithGlobals<{ json?: boolean; quiet?: boolean; cwd?: string; config?: string }>();
    invocation.given = {
      flags: givenFlags(action),
      options: optionTableOf(program),
      json: typed.json === true,
      quiet: typed.quiet === true,
      ...(typed.cwd === undefined ? {} : { cwd: typed.cwd }),
      ...(typed.config === undefined ? {} : { config: typed.config }),
    };
  });
  program.hook('postAction', (_program, action) => {
    ran.path = commandPath(program, action).split(' ');
  });
}

/** Prints the next steps of a command that has ended, unless the command printed them itself (a run does, before `report:`). */
async function printNextSteps(io: Io, invocation: Invocation): Promise<void> {
  const { outcome, given } = invocation;
  if (invocation.hintsShown || outcome === undefined || given === undefined) return;
  const hints = await hintsFor(io, outcome, given);
  if (hints.length > 0) io.err(`${nextLines(hints).join('\n')}\n`);
}

/**
 * `io.err` with the secrets of every config this command line has loaded so far masked: a later error, of any command, may quote a
 * value of the config from a spec or another file (D178). Stdout is data, and is not touched. Nor are the `next:` hints that `runCli`
 * prints when a command has ended (`printNextSteps` writes to `io` itself): a masked command cannot be pasted. A run prints its
 * hints with its summary, through this writer, so those are masked like the rest of the run's lines.
 */
function maskedErr(io: Io, invocation: Invocation): Io['err'] {
  let count = 0;
  let mask: Scrub = (text) => text;
  return (text) => {
    if (invocation.secrets.length !== count) {
      count = invocation.secrets.length;
      mask = scrubberFor(invocation.secrets);
    }
    io.err(mask(text));
  };
}

export async function runCli(argv: string[], io: Io): Promise<number> {
  let code = 0;
  // every command line has one invocation: the facts its command sets, and the outcome made from them when it ends
  const invocation = io.invocation ?? newInvocation();
  const program = buildProgram({ ...io, invocation, err: maskedErr(io, invocation) }, (c) => {
    code = c;
  });
  const ran: { path: string[] | undefined } = { path: undefined };
  recordRan(program, ran, invocation);
  try {
    await program.parseAsync(argv, { from: 'user' });
    if (ran.path !== undefined) invocation.outcome = finishOutcome(invocation, ran.path[0] as CommandName, code, ran.path[1]);
    await printNextSteps(io, invocation);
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
