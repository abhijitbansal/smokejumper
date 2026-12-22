import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface GitRootSearch {
  /** The nearest folder at or above the start that holds a `.git` entry, or null. */
  root: string | null;
  /** The reason the guard gave when it stopped the walk before a root was found. */
  stopped?: string;
}

/** True when `.git` is in `dir`: a folder, or the file of a linked work tree or a submodule. Any other error than "not there" is thrown. */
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

/**
 * The one finder of the folder that holds a repository: the nearest folder at or above `start` (itself included) that holds a `.git`
 * entry, read without starting git. Whoever needs a root asks here: the skill installer takes the plain answer, and the config lookup
 * adds a `guard` that is asked before each step up. A guard that returns text stops the walk at once, with that text as the reason.
 * `start` is used as given: a caller that wants the real path takes it first.
 */
export async function findGitRoot(start: string, guard?: (parent: string) => Promise<string | null>): Promise<GitRootSearch> {
  for (let dir = start; ; ) {
    if (await hasGitEntry(dir)) return { root: dir };
    const parent = dirname(dir);
    if (parent === dir) return { root: null };
    const stopped = guard === undefined ? null : await guard(parent);
    if (stopped !== null) return { root: null, stopped };
    dir = parent;
  }
}
