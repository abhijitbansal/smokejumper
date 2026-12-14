import { lstat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

async function hasGitEntry(dir: string): Promise<boolean> {
  try {
    await lstat(join(dir, '.git'));
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** The nearest ancestor of `cwd` (itself included) that holds a `.git` entry (a directory, or a file as in a worktree), else `cwd`. */
export async function projectRoot(cwd: string): Promise<string> {
  const start = resolve(cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    if (await hasGitEntry(dir)) return dir;
    if (dirname(dir) === dir) return cwd;
  }
}
