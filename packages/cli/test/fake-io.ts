import { Command } from 'commander';
import type { Io } from '../src/io';

export interface FakeIo {
  io: Io;
  stdout(): string;
  stderr(): string;
}

/** An Io that records what a command prints, with its own environment (never process.env). */
export function fakeIo(cwd: string, env: Record<string, string | undefined> = {}): FakeIo {
  let out = '';
  let err = '';
  return {
    io: {
      cwd,
      env,
      out: (t) => {
        out += t;
      },
      err: (t) => {
        err += t;
      },
    },
    stdout: () => out,
    stderr: () => err,
  };
}

type Register = (program: Command, io: Io, setCode: (code: number) => void) => void;

/**
 * A program with buildProgram's global options and exitOverride, holding only the command under
 * test, so a test can check how its flags reach run<Name> (program.ts registers the real list).
 * `run` resolves with the code the command set; commander errors reject with a CommanderError.
 */
export function programWith(register: Register, io: Io): { run(args: string[]): Promise<number> } {
  return {
    async run(args) {
      let code = -1;
      const program = new Command('smokejumper')
        .option('--config <file>')
        .option('--cwd <dir>')
        .option('--quiet')
        .option('--verbose')
        .exitOverride()
        .configureOutput({ writeOut: (s) => io.out(s), writeErr: (s) => io.err(s) });
      register(program, io, (c) => {
        code = c;
      });
      await program.parseAsync(args, { from: 'user' });
      return code;
    },
  };
}
