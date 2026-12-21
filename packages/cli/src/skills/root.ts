import { resolve } from 'node:path';
import { findGitRoot } from '@smokejumper/spec';

/** The nearest ancestor of `cwd` (itself included) that holds a `.git` entry (a directory, or a file as in a worktree), else `cwd`. */
export async function projectRoot(cwd: string): Promise<string> {
  const { root } = await findGitRoot(resolve(cwd));
  return root ?? cwd;
}
