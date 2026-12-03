import { Command } from 'commander';
import type { Io } from '../src/io';

export interface FakeIo {
  io: Io;
  stdout(): string;
  stderr(): string;
}

/**
 * An Io that records what a command prints, with its own environment (never process.env).
 * It also carries the members feat/v0.1 added to Io (stdoutIsTTY, platform, open), so it
 * typechecks against both shapes; init, comment and impact never use them.
 */
export function fakeIo(cwd: string, env: Record<string, string | undefined> = {}): FakeIo {
  let out = '';
  let err = '';
  const io = {
    cwd,
    env,
    stdoutIsTTY: false,
    platform: process.platform,
    out: (t: string) => {
      out += t;
    },
    err: (t: string) => {
      err += t;
    },
    open: async (target: string): Promise<void> => {
      throw new Error(`fakeIo does not open files (asked for ${target})`);
    },
  };
  // A variable, not a literal: no excess-property check against an Io without the newer members.
  const typed: Io = io;
  return { io: typed, stdout: () => out, stderr: () => err };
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
