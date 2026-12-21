// What a run records of its git working tree (D346): the commit, the branch, and how many files are not committed. Real
// git in temp folders; a repository whose config names commands must not get one of them run.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, realpath, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { makeTempDir } from '../../../test/helpers/tmp';
import { commitAll, git, writeFiles } from './git-repo';

export const tracked = (repo: string): string => join(repo, 'tracked.txt');

/** A repository with one commit on `main`, which holds `tracked.txt` and what `files` adds. */
export async function cleanRepo(files: Record<string, string> = {}): Promise<{ repo: string; head: string }> {
  const repo = await realpath(await makeTempDir('sj-prov-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFiles(repo, { 'tracked.txt': 'one\n', ...files });
  commitAll(repo, 'base');
  return { repo, head: git(repo, 'rev-parse', 'HEAD').trim() };
}

/** A plain git, with the caller's environment: it may exit with an error, and the cases only look for what it started. */
export function plainGit(repo: string, args: string[], withEnv: NodeJS.ProcessEnv = process.env): void {
  try {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore', env: { ...withEnv, GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } });
  } catch {
    // the exit code is not what the control looks at
  }
}

/** An executable shell script in its own folder. */
export async function script(body: string): Promise<string> {
  const file = join(await realpath(await makeTempDir('sj-prov-bin-')), 'run.sh');
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

/** The path of the real git, found the way a shell would. */
export function realGit(): string {
  const found = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, 'git')).find((p) => existsSync(p));
  if (!found) throw new Error('no git on PATH');
  return found;
}

/** A folder to use as PATH that holds one `git`, which is the given script. */
export async function binWith(body: string): Promise<string> {
  const bin = await realpath(await makeTempDir('sj-prov-path-'));
  await writeFile(join(bin, 'git'), `#!/bin/sh\n${body}\n`);
  await chmod(join(bin, 'git'), 0o755);
  return bin;
}
