import { spawn } from 'node:child_process';

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  stdoutIsTTY: boolean;
  platform: NodeJS.Platform;
  out(text: string): void;
  err(text: string): void;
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
