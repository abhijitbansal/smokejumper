import { realpath } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

/** What a hint says when it cannot tell how the tool was started: it works from a project install, from the npx cache and from a global install. */
export const NPX_PREFIX = 'npx smokejumper';
const BARE_PREFIX = 'smokejumper';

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

/**
 * How the person ran the tool, as the prefix of a hint's commands. `entryFile` is the file this process runs (the io's `entryFile`).
 * It is `smokejumper` only when no package manager started the tool and the first `smokejumper` on the path is that same file
 * (a global install, or a `node_modules/.bin` on the path). Everything else, and every case where the answer is unknown (no entry
 * file, no path, Windows), is `npx smokejumper`, the text `init` always printed.
 */
export async function launcherPrefix(input: { env: Readonly<Record<string, string | undefined>>; entryFile?: string; platform?: NodeJS.Platform }): Promise<string> {
  const userAgent = input.env['npm_config_user_agent'];
  const { entryFile } = input;
  if (entryFile === undefined || input.platform === 'win32' || (userAgent !== undefined && userAgent !== '')) return prefixFor({ userAgent, typedAsIs: false });
  const [onPath, running] = await Promise.all([firstOnPath(input.env['PATH']), realOrNull(entryFile)]);
  return prefixFor({ userAgent, typedAsIs: onPath !== null && onPath === running });
}
