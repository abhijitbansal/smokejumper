import { spawn } from 'node:child_process';
import type { Writable } from 'node:stream';
import type { Invocation } from './outcome';

/**
 * Resolves when `stream` has room again: at once when it never needed it, else on `drain`. It also resolves when the stream closes
 * or fails, so a reader that went away (`| head`) never leaves the command waiting for a drain that cannot come. The listeners are
 * removed when it settles. What a failure does after that is not this function's: the stream still emits its own `error`.
 */
export function drainOf(stream: Writable): Promise<void> {
  if (!stream.writableNeedDrain) return Promise.resolve();
  return new Promise((resolve) => {
    const settle = (): void => {
      stream.off('drain', settle);
      stream.off('close', settle);
      stream.off('error', settle);
      resolve();
    };
    stream.once('drain', settle);
    stream.once('close', settle);
    stream.once('error', settle);
  });
}

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  stdoutIsTTY: boolean;
  platform: NodeJS.Platform;
  out(text: string): void;
  err(text: string): void;
  /**
   * Resolves when what `out` wrote has been taken by the reader. A command that writes a lot (`logs`) awaits it between pieces, so the
   * runtime does not queue the whole output in memory when stdout is a pipe. Absent: nothing to wait for (a hand-built `Io` of a test).
   */
  drained?: () => Promise<void>;
  /** Whether stderr is a terminal; absent reads as false, so a hand-built `Io` of a test needs none. */
  stderrIsTTY?: boolean;
  /** The width of the terminal on stderr, when it is one and says. */
  stderrColumns?: () => number | undefined;
  /** The height of the terminal on stderr, when it is one and says. */
  stderrRows?: () => number | undefined;
  /** The user id of the process (POSIX); the run log's folder must belong to it. */
  uid?: number;
  /** The script this process runs (`process.argv[1]`), so a hint can tell how the tool was started (`next-steps/launcher.ts`); absent in a hand-built `Io`. */
  entryFile?: string;
  /** Open a file with the desktop's default application. */
  open(target: string): Promise<void>;
  /**
   * What one command line shares: the facts it sets and the config files it announced (`outcome.ts`). `runCli` makes it when the
   * `Io` has none; a hand-built `Io` of a test has none, and the helpers then keep nothing.
   */
  invocation?: Invocation;
}

export function openerFor(platform: NodeJS.Platform): string | null {
  if (platform === 'darwin') return 'open';
  if (platform === 'linux') return 'xdg-open';
  return null;
}

export function processIo(): Io {
  return {
    cwd: process.cwd(),
    env: process.env,
    stdoutIsTTY: process.stdout.isTTY === true,
    platform: process.platform,
    out: (t) => void process.stdout.write(t),
    err: (t) => void process.stderr.write(t),
    drained: () => drainOf(process.stdout),
    stderrIsTTY: process.stderr.isTTY === true,
    stderrColumns: () => process.stderr.columns,
    stderrRows: () => process.stderr.rows,
    ...(process.getuid ? { uid: process.getuid() } : {}),
    ...(process.argv[1] !== undefined ? { entryFile: process.argv[1] } : {}),
    open: (target) =>
      new Promise((resolve, reject) => {
        const opener = openerFor(process.platform);
        if (!opener) return reject(new Error(`no opener for ${process.platform}`));
        const child = spawn(opener, [target], { stdio: 'ignore', detached: true });
        child.once('error', reject);
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      }),
  };
}
