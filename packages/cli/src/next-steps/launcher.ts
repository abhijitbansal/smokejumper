import { realpath } from 'node:fs/promises';
import type { Io } from '../io';
import { delimiter, dirname, join, sep } from 'node:path';

/** What a printed command starts with when the tool cannot tell how the tool was started: it works from a project install, from the npx cache and from a global install. */
export const NPX_PREFIX = 'npx smokejumper';
const BARE_PREFIX = 'smokejumper';
/** For a tool installed in the project: `npx` then runs that one and never downloads another. */
const NO_INSTALL_PREFIX = 'npx --no-install smokejumper';

/**
 * The words a person types before a command. A package manager that starts the tool (`npx`, `npm exec`, `pnpm exec`, `yarn`, `bun`)
 * sets `npm_config_user_agent`; then the person (or the script) used `npx`, and so does the hint. With none set the tool was typed
 * as a program, and the bare name works when `typedAsIs` says the first `smokejumper` on the path is this very file.
 */
export function prefixFor(input: { userAgent: string | undefined; typedAsIs: boolean }): string {
  if (input.userAgent !== undefined && input.userAgent !== '') return NPX_PREFIX;
  return input.typedAsIs ? BARE_PREFIX : NPX_PREFIX;
}

async function realOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/** The first `smokejumper` on the path, followed through links, or null. */
async function firstOnPath(pathVariable: string | undefined): Promise<string | null> {
  for (const dir of (pathVariable ?? '').split(delimiter)) {
    if (dir === '') continue;
    const found = await realOrNull(join(dir, BARE_PREFIX));
    if (found !== null) return found;
  }
  return null;
}

/** Whether `running` is in the `node_modules` of `cwd` or of a folder above it: an install `npx` finds from `cwd`. */
function isInProject(running: string, cwd: string): boolean {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (running.startsWith(join(dir, 'node_modules') + sep)) return true;
    if (dirname(dir) === dir) return false;
  }
}

/**
 * How an installed tool was run, for `startedAs`, which is what prints a command. `entryFile` is the file this process runs (the io's `entryFile`).
 * It is `smokejumper` only when no package manager started the tool and the first `smokejumper` on the path is that same file
 * (a global install, or a `node_modules/.bin` on the path). Else, a file installed in the project of `cwd` is run with
 * `npx --no-install`. Everything else, and every case where the answer is unknown (no entry file, Windows), is
 * `npx smokejumper`, the text `init` always printed.
 */
export async function launcherPrefix(input: { env: Readonly<Record<string, string | undefined>>; entryFile?: string; cwd?: string; platform?: NodeJS.Platform }): Promise<string> {
  const userAgent = input.env['npm_config_user_agent'];
  const { entryFile } = input;
  if (entryFile === undefined || input.platform === 'win32') return prefixFor({ userAgent, typedAsIs: false });
  const byManager = userAgent !== undefined && userAgent !== '';
  const [onPath, running, cwd] = await Promise.all([byManager ? null : firstOnPath(input.env['PATH']), realOrNull(entryFile), input.cwd === undefined ? null : realOrNull(input.cwd)]);
  const prefix = prefixFor({ userAgent, typedAsIs: onPath !== null && onPath === running });
  return prefix === NPX_PREFIX && running !== null && cwd !== null && isInProject(running, cwd) ? NO_INSTALL_PREFIX : prefix;
}

/**
 * The first words of every command the CLI prints: a `next:` hint, a pack, a line that names what to run (D533). So what is printed
 * can be run as it stands. As `launcherPrefix`, and `node <file>` for a file that nobody installed, which `npx smokejumper` would
 * download in another version. With no entry file nothing is known, and it is `npx smokejumper`.
 */
export async function startedAs(io: Pick<Io, 'env' | 'cwd'> & Partial<Pick<Io, 'entryFile' | 'platform'>>): Promise<string> {
  const { entryFile, platform } = io;
  if (entryFile === undefined) return NPX_PREFIX;
  const prefix = await launcherPrefix({ env: io.env, cwd: io.cwd, entryFile, ...(platform === undefined ? {} : { platform }) });
  const byManager = (io.env['npm_config_user_agent'] ?? '') !== '';
  return prefix === NPX_PREFIX && !byManager && platform !== 'win32' ? `node '${entryFile.replace(/'/g, `'\\''`)}'` : prefix;
}
