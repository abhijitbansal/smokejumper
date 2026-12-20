import { spawn } from 'node:child_process';

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  stdoutIsTTY: boolean;
  platform: NodeJS.Platform;
  out(text: string): void;
  err(text: string): void;
  /** Whether stderr is a terminal; absent reads as false, so a hand-built `Io` of a test needs none. */
  stderrIsTTY?: boolean;
  /** The width of the terminal on stderr, when it is one and says. */
  stderrColumns?: () => number | undefined;
  /** The height of the terminal on stderr, when it is one and says. */
  stderrRows?: () => number | undefined;
  /** The user id of the process (POSIX); the run log's folder must belong to it. */
  uid?: number;
  /** Open a file with the desktop's default application. */
  open(target: string): Promise<void>;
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
    stderrIsTTY: process.stderr.isTTY === true,
    stderrColumns: () => process.stderr.columns,
    stderrRows: () => process.stderr.rows,
    ...(process.getuid ? { uid: process.getuid() } : {}),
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
