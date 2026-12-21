import { readRunGit, type GitRead, type ReadRunGitOptions } from '../src/provenance/git';

/**
 * `readRunGit` without the names of the uncommitted files (`git.files`, `git.moreFiles`; v0.4). The tests that use it pin the commit,
 * the branch, the dirty flag and the counts, with the whole object compared, so a key that is not meant to be there still fails them.
 * The names are pinned where they are made: `provenance-git-files.test.ts`.
 */
export async function readRunGitCounts(cwd: string, opts: ReadRunGitOptions): Promise<GitRead> {
  const read = await readRunGit(cwd, opts);
  if (read.git === null) return read;
  const { files: _files, moreFiles: _more, ...counts } = read.git;
  return { ...read, git: counts };
}
