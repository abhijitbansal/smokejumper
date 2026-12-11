import { Command, CommanderError } from 'commander';
import { register as registerBaseline } from './commands/baseline';
import { register as registerComment } from './commands/comment';
import { register as registerCrawl } from './commands/crawl';
import { register as registerImpact } from './commands/impact';
import { register as registerInit } from './commands/init';
import { register as registerPlan } from './commands/plan';
import { register as registerReport } from './commands/report';
import { register as registerReview } from './commands/review';
import { register as registerRun } from './commands/run';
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
  registerCrawl(program, io, setCode);
  registerImpact(program, io, setCode);
  registerRun(program, io, setCode);
  registerBaseline(program, io, setCode);
  registerReport(program, io, setCode);
  registerReview(program, io, setCode);
  registerPlan(program, io, setCode);
  registerComment(program, io, setCode);
  return program;
}

function flagsOf(cmd: Command): string[] {
  return cmd.options.map((o) => o.flags);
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
    const named = argv.find((a) => program.commands.some((c) => c.name() === a));
    const cmd = program.commands.find((c) => c.name() === named);
    if (cmd) io.err(`accepted options for ${cmd.name()}: ${[...flagsOf(cmd), ...flagsOf(program)].join(', ')}\n`);
    else io.err(`accepted options: ${flagsOf(program).join(', ')}\n`);
    if (!cmd) io.err(`accepted commands: ${program.commands.map((c) => c.name()).join(', ')}\n`);
    return 2;
  }
}
