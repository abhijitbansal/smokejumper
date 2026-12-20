import { execFile } from 'node:child_process';
import { FILTER_LIST_ARGS, filterNamesOf, filterOffFlags, findGit, GIT_GUARDS, gitEnvFor } from '@smokejumper/spec';
import type { ChangedFile } from './types';

// Plumbing flags left out of error messages so they read like the command a person would type.
const OUTPUT_FLAGS = new Set(['-z', '--no-color', '--no-ext-diff', '--no-relative', '--ignore-submodules=dirty', '--end-of-options', '--']);

/** A git command failed (unknown base, shallow history, not a repository, git missing). */
export class GitError extends Error {
  readonly args: readonly string[];
  /** git's own error output, trimmed. */
  readonly stderr: string;
  /** git's exit code, or null when git could not be started. */
  readonly exitCode: number | null;

  constructor(args: readonly string[], stderr: string, exitCode: number | null) {
    const detail = stderr.trim() || 'no error output';
    const command = args.filter((a) => !OUTPUT_FLAGS.has(a)).join(' ');
    super(`git ${command} failed${exitCode === null ? '' : ` (exit ${exitCode})`}: ${detail}`);
    this.name = 'GitError';
    this.args = args;
    this.stderr = stderr.trim();
    this.exitCode = exitCode;
  }
}

const MAX_BUFFER = 512 * 1024 * 1024;

/** One git call as it is started: the program, the arguments with the guards in front, and the environment. */
export interface GitStart {
  file: string;
  args: string[];
  env: Record<string, string | undefined>;
}

/**
 * How every git of this package is started (D346 (5a), (11)): by the absolute path of the git on PATH, never by the bare name,
 * because `cwd` is the project, which may be somebody else's clone with a program named git in it; with the guards that keep a
 * repository's config from running a command (a file system monitor, a hook; `before` carries the per-repository ones, see
 * `filterGuards`); and in an environment without the variables that point git at another repository. Null when no absolute entry of
 * PATH holds a git.
 */
export function guardedGit(cwd: string, args: readonly string[], before: readonly string[] = []): GitStart | null {
  const env = gitEnvFor(process.env);
  const file = findGit(env, cwd);
  return file === null ? null : { file, args: [...GIT_GUARDS, ...before, ...args], env };
}

/** Runs git in `cwd` and resolves with stdout; rejects with GitError. Never prompts. `before` goes in front of the subcommand. */
export function runGit(cwd: string, args: readonly string[], before: readonly string[] = []): Promise<string> {
  return new Promise((resolve, reject) => {
    const start = guardedGit(cwd, args, before);
    if (start === null) {
      reject(new GitError(args, 'no git program found in an absolute entry of PATH', null));
      return;
    }
    execFile(
      start.file,
      start.args,
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        env: start.env,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        const exitCode = typeof error.code === 'number' ? error.code : null;
        reject(new GitError(args, stderr || error.message, exitCode));
      },
    );
  });
}

/**
 * The `-c` flags that switch off every filter command (`filter.<name>.clean`, `smudge`, `process`) of the repository's config, for the
 * calls that compare the work tree with the index: `git diff HEAD` hashes a file whose stat changed, through its clean filter, which
 * is a command (D346 (11), measured). A name that cannot be passed with `-c` is a git error.
 */
async function filterGuards(gitRoot: string): Promise<string[]> {
  let listed: string;
  try {
    listed = await runGit(gitRoot, FILTER_LIST_ARGS);
  } catch (error) {
    // exit 1 is "no key matches": no filter
    if (error instanceof GitError && error.exitCode === 1) return [];
    throw error;
  }
  const flags = filterOffFlags(filterNamesOf(listed));
  if (flags === null) throw new GitError(FILTER_LIST_ARGS, 'a filter of the repository has a name that cannot be switched off', null);
  return flags;
}

// Flags that keep the output machine-readable whatever the user's git config says
// (diff.relative, color.diff, diff.external), and --end-of-options so a ref that starts
// with "-" is read as a revision, never as an option. --ignore-submodules=dirty: the work-tree diff would otherwise start a git
// inside each checked-out submodule to look for edits, and that git reads the config of the submodule (`.git/modules/<name>/config`),
// whose filters (`filterGuards` knows only the names of the repository) are commands (D346 (11)). A submodule counts by the commit it
// is at, as in the provenance read (D346 (3b)); an edit inside its own folder does not.
const DIFF = ['diff', '--name-status', '-z', '-M', '--no-color', '--no-ext-diff', '--no-relative', '--ignore-submodules=dirty', '--end-of-options'];

interface DiffEntry {
  status: ChangedFile['status'];
  path: string;
}

/** Parses `git diff --name-status -z` output. A rename is D old + A new; a copy is A new. */
function parseNameStatus(out: string, renames: Map<string, string>): DiffEntry[] {
  const parts = out.split('\0');
  const entries: DiffEntry[] = [];
  let i = 0;
  while (i < parts.length) {
    const code = parts[i++] ?? '';
    if (code === '') continue;
    const letter = code[0];
    if (letter === 'R' || letter === 'C') {
      const from = parts[i++];
      const to = parts[i++];
      if (from === undefined || to === undefined) break;
      if (letter === 'R') {
        entries.push({ status: 'D', path: from });
        renames.set(from, to);
      }
      entries.push({ status: 'A', path: to });
      continue;
    }
    const path = parts[i++];
    if (path === undefined) break;
    // T (type change), U (unmerged) and anything unknown count as modified.
    entries.push({ status: letter === 'A' ? 'A' : letter === 'D' ? 'D' : 'M', path });
  }
  return entries;
}

export interface ChangeSet {
  files: ChangedFile[];
  /** Rename source -> rename target, as git detected them (repo-root-relative). */
  renames: Map<string, string>;
}

/**
 * Changed files plus the rename pairs git detected. The public `getChangedFiles` drops the
 * pairs; `computeImpact` uses them so a renamed file is judged by its new name.
 */
export async function collectChanges(
  gitRoot: string,
  base: string,
  opts: { head?: string; workingTree?: boolean; untrackedFrom?: string } = {},
): Promise<ChangeSet> {
  const head = opts.head ?? 'HEAD';
  // The working tree belongs to HEAD; comparing another ref leaves it out unless asked.
  const workingTree = opts.workingTree ?? head === 'HEAD';
  const off = workingTree ? await filterGuards(gitRoot) : [];
  const commands: Array<{ cwd: string; args: readonly string[] }> = [{ cwd: gitRoot, args: [...DIFF, `${base}...${head}`, '--'] }];
  if (workingTree) {
    // staged and unstaged changes to tracked files
    commands.push({ cwd: gitRoot, args: [...DIFF, 'HEAD', '--'] });
    // Untracked files: the whole repository (':/'), or only the directory `untrackedFrom` (pathspec '.'),
    // so a project in a monorepo is not escalated by an untracked file in a sibling package.
    // --full-name keeps the paths repository-relative either way.
    commands.push({
      cwd: opts.untrackedFrom ?? gitRoot,
      args: ['ls-files', '-z', '--others', '--exclude-standard', '--full-name', '--', opts.untrackedFrom === undefined ? ':/' : '.'],
    });
  }
  const [committed = '', tracked = '', untracked = ''] = await Promise.all(commands.map(({ cwd, args }) => runGit(cwd, args, off)));

  const renames = new Map<string, string>();
  const entries = [...parseNameStatus(committed, renames), ...parseNameStatus(tracked, renames)];
  for (const path of untracked.split('\0')) if (path !== '') entries.push({ status: 'A', path });

  // Last status wins, except a delete followed by an add of the same path, which is a modification.
  const byPath = new Map<string, ChangedFile['status']>();
  for (const { status, path } of entries) {
    byPath.set(path, byPath.get(path) === 'D' && status === 'A' ? 'M' : status);
  }
  const files = [...byPath].map(([path, status]) => ({ path, status })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, renames };
}

/**
 * Files changed between `base` and `head` (merge-base diff, `base...head`), plus staged,
 * unstaged and untracked files when `workingTree` is true. `workingTree` defaults to true when
 * `head` is HEAD (or not given) and to false for any other ref.
 * Paths are repo-root-relative posix; renames become D old + A new. Throws GitError.
 */
export async function getChangedFiles(
  gitRoot: string,
  base: string,
  opts: { head?: string; workingTree?: boolean } = {},
): Promise<ChangedFile[]> {
  return (await collectChanges(gitRoot, base, opts)).files;
}
