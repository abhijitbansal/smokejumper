// What a run records of the git working tree it was started in (D346): the commit, the branch, and how many files are
// not committed. The folder may be somebody else's repository, so git starts with no command from its config, no index
// write, no pager and no transport; git is trusted, and so are the user's own global and system config.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { capText, type GitReason, type RunGit } from '@smokejumper/core';
import { findGit, GIT_GUARDS, gitEnvFor } from '@smokejumper/spec';
import { plainLine } from '../text';

/** The most time a call that only reads a name or a hash is given: the run is waiting for it. */
const READ_TIMEOUT_MS = 2_000;
/** `status` hashes the files that look changed, so a large repository is given longer. */
const STATUS_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** The characters of a branch name kept in front of the note `capText` adds. */
const BRANCH_CHARS = 200;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** `filter.<name>.clean` and the three other keys that make git start a command to compare a file. */
const FILTER_KEY = /^filter\.(.*)\.(?:clean|smudge|process|required)$/s;

export type GitRead = { git: RunGit; reason?: GitReason } | { git: null; reason: GitReason };

export interface ReadRunGitOptions {
  env: Readonly<Record<string, string | undefined>>;
  /** Paths whose files are not counted (the runs folder and the cache folder), relative to `cwd` or absolute. */
  ignore?: readonly string[];
  timeoutMs?: number;
  statusTimeoutMs?: number;
}

type Call = { kind: 'ok'; stdout: string } | { kind: 'timeout' } | { kind: 'no-git' } | { kind: 'failed'; code: unknown };

/**
 * One git call, never through a shell. It settles at its own timeout, and kills what it started. Measured on Node 24.7: when git
 * exits but leaves a child (a file system monitor) holding the output pipe, `execFile` alone gave an empty answer that read as
 * `not-a-repo`; the timer of its own says `timeout`.
 */
function callGit(gitPath: string, cwd: string, env: Record<string, string | undefined>, args: string[], timeoutMs: number): Promise<Call> {
  return new Promise((done) => {
    let settled = false;
    const settle = (call: Call): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(call);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      settle({ kind: 'timeout' });
    }, timeoutMs);
    const child: ChildProcess = execFile(
      gitPath,
      [...GIT_GUARDS, ...args],
      { cwd, env, timeout: timeoutMs, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout) => {
        if (!error) return settle({ kind: 'ok', stdout });
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return settle({ kind: 'no-git' });
        // killed by its own timeout (an output over the limit is killed too, and has a code of its own)
        if (error.killed && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return settle({ kind: 'timeout' });
        settle({ kind: 'failed', code });
      },
    );
  });
}

const nothing = (reason: GitReason): GitRead => ({ git: null, reason });

/** The reason a call that did not answer stands for, or null when it answered. */
function reasonOfSilence(call: Call, whenFailed: GitReason): GitReason | null {
  if (call.kind === 'ok') return null;
  if (call.kind === 'timeout') return 'timeout';
  if (call.kind === 'no-git') return 'no-git';
  return whenFailed;
}

/** An entry of `ignore` that lies inside `cwd`, as a path relative to it with `/` for a separator; null for any other. */
async function insidePath(cwd: string, entry: string): Promise<string | null> {
  const realOr = (path: string): Promise<string> => realpath(path).catch(() => path);
  const realCwd = await realOr(cwd);
  let inside: string | null;
  if (isAbsolute(entry)) {
    // through realpath when it exists, so `/tmp` and `/private/tmp` agree; else the name as written
    inside = relativeInside(realCwd, await realOr(entry)) ?? relativeInside(cwd, entry);
  } else {
    if (entry.split(/[\\/]/).includes('..')) return null;
    inside = relativeInside(realCwd, await realOr(resolve(realCwd, entry)));
  }
  return inside === null ? null : inside.split(sep).join('/');
}

/** `path` relative to `folder`, or null when it is the folder itself or lies outside it. */
function relativeInside(folder: string, path: string): string | null {
  const rel = relative(folder, path);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel;
}

/** The `-c` flags that switch off every filter command of the repository, or null when a name cannot be passed with `-c`. */
function filterOffFlags(names: readonly string[]): string[] | null {
  if (names.some((name) => name.includes('=') || name.includes('\n'))) return null;
  return names.flatMap((name) => [
    '-c',
    `filter.${name}.clean=`,
    '-c',
    `filter.${name}.smudge=`,
    '-c',
    `filter.${name}.process=`,
    '-c',
    `filter.${name}.required=false`,
  ]);
}

/**
 * The commit, the branch and the number of uncommitted files of the work tree that holds `cwd`, in at most
 * 2 + 2 + 5 seconds. It never throws: what could not be read is a `reason`. The commit outlives a failed dirty read.
 */
export async function readRunGit(cwd: string, opts: ReadRunGitOptions): Promise<GitRead> {
  const env = gitEnvFor(opts.env);
  const readMs = opts.timeoutMs ?? READ_TIMEOUT_MS;
  const statusMs = opts.statusTimeoutMs ?? STATUS_TIMEOUT_MS;
  // git is started by an absolute path, never by the bare name: a program named git in `cwd` must not run (D346 (5a))
  const gitPath = findGit(env, cwd);
  if (gitPath === null) return nothing('no-git');
  const call = (args: string[], ms = readMs): Promise<Call> => callGit(gitPath, cwd, env, args, ms);

  const inside = await call(['rev-parse', '--is-inside-work-tree']);
  if (inside.kind !== 'ok' || inside.stdout.trim() !== 'true') return nothing(reasonOfSilence(inside, 'not-a-repo') ?? 'not-a-repo');

  const [head, branchCall, filters, topCall, sparseCall] = await Promise.all([
    call(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    call(['symbolic-ref', '--quiet', '--short', 'HEAD']),
    call(['config', '-z', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process|required)$']),
    call(['rev-parse', '--show-toplevel']),
    call(['config', '--bool', 'core.sparseCheckout']),
  ]);
  const noHead = reasonOfSilence(head, 'no-commit');
  if (noHead !== null || head.kind !== 'ok') return nothing(noHead ?? 'error');
  const commit = head.stdout.trim();
  if (!COMMIT.test(commit)) return nothing('error');
  // a failure of any kind is a detached HEAD: the commit is what matters
  const branch = branchCall.kind === 'ok' && branchCall.stdout.trim() !== '' ? capText(plainLine(branchCall.stdout.trim()), BRANCH_CHARS) : null;

  const unknown = (reason: GitReason): GitRead => ({ git: { commit, branch, dirty: null, changedFiles: null }, reason });

  // exit 1 is "no key matches": no filter
  let names: string[] = [];
  if (filters.kind === 'timeout') return unknown('timeout');
  if (filters.kind === 'ok') {
    names = [...new Set(filters.stdout.split('\0').flatMap((key) => FILTER_KEY.exec(key)?.[1] ?? []))];
  } else if (filters.kind !== 'failed' || filters.code !== 1) {
    return unknown('error');
  }
  const off = filterOffFlags(names);
  if (off === null) return unknown('error');
  if (topCall.kind !== 'ok' || topCall.stdout.replace(/\n$/, '') === '') return unknown(reasonOfSilence(topCall, 'error') ?? 'error');
  const top = topCall.stdout.replace(/\n$/, '');
  // exit 1 is "not set": not a sparse checkout
  if (sparseCall.kind === 'timeout') return unknown('timeout');
  if (sparseCall.kind !== 'ok' && !(sparseCall.kind === 'failed' && sparseCall.code === 1)) return unknown('error');
  const sparse = sparseCall.kind === 'ok' && sparseCall.stdout.trim() === 'true';

  const ignored = (await Promise.all((opts.ignore ?? []).map((entry) => insidePath(cwd, entry)))).filter((p): p is string => p !== null);
  const counted = await countUncommitted(
    (args) => call(args, statusMs),
    () => scanIndexFlags(gitPath, cwd, env, top, sparse, statusMs),
    off,
    ignored,
  );
  if (typeof counted !== 'number') return unknown(counted);
  return { git: { commit, branch, dirty: counted > 0, changedFiles: counted } };
}

type Scan = { kind: 'ok'; hidden: boolean } | { kind: 'timeout' } | { kind: 'no-git' } | { kind: 'failed'; code: unknown };

/** The tag `ls-files -v` gives an entry that is skip-worktree (`S`), or assume-unchanged (the tag in lower case: `h`, `s`, `m`, ...). */
const SKIP_WORKTREE_TAG = 0x53;
const isFlaggedTag = (tag: number | undefined): boolean => tag === SKIP_WORKTREE_TAG || (tag !== undefined && tag >= 0x61 && tag <= 0x7a);

/**
 * Whether the index has an entry marked assume-unchanged or skip-worktree that hides an edit or a deletion: `status` does not look at
 * such a file, so a change of it reads as a clean tree (D346 (3a)). `ls-files -v -z` lists the whole index, so it is read as it comes
 * and each record is looked at once, and not collected: a call may answer with 8 MiB, and an index of 200,000 files is more than that.
 * Only a skip-worktree entry whose file is gone, in a sparse checkout (`sparse`: `core.sparseCheckout`), is not a hidden change.
 * The path is the bytes git wrote, so a name that is not UTF-8 is still found. It stops at the first hidden file, and settles at its
 * own timeout like every call.
 */
function scanIndexFlags(gitPath: string, cwd: string, env: Record<string, string | undefined>, top: string, sparse: boolean, timeoutMs: number): Promise<Scan> {
  return new Promise((done) => {
    let settled = false;
    let rest: Buffer = Buffer.alloc(0);
    const prefix = Buffer.from(`${top}/`);
    const settle = (scan: Scan): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(scan);
    };
    const child = spawn(gitPath, [...GIT_GUARDS, 'ls-files', '-v', '-z', '--full-name', '--', ':/'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      settle({ kind: 'timeout' });
    }, timeoutMs);
    /**
     * `<tag> <path>`: whether the entry hides something from `status`. A lower-case tag (assume-unchanged) does, whether its file is
     * there or not: git never removes such a file, and does not report a deletion of it. An `S` entry does when its file is there (any
     * kind of file: a link is a file that is there), and when its file is gone unless this is a sparse checkout, where git removes the
     * files outside the cone. Only ENOENT and ENOTDIR mean gone: a file that cannot be looked at is not taken for gone.
     */
    const hides = (record: Buffer): boolean => {
      const tag = record[0];
      if (!isFlaggedTag(tag) || record[1] !== 0x20) return false;
      if (tag !== SKIP_WORKTREE_TAG) return true;
      try {
        lstatSync(Buffer.concat([prefix, record.subarray(2)]));
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return !(sparse && (code === 'ENOENT' || code === 'ENOTDIR'));
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      const data = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
      let start = 0;
      for (let end = data.indexOf(0, start); end !== -1; end = data.indexOf(0, start)) {
        if (hides(data.subarray(start, end))) {
          child.kill('SIGKILL');
          settle({ kind: 'ok', hidden: true });
          return;
        }
        start = end + 1;
      }
      rest = Buffer.from(data.subarray(start));
    });
    child.on('error', (error) => settle((error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'no-git' } : { kind: 'failed', code: (error as NodeJS.ErrnoException).code }));
    child.on('close', (code) => settle(code === 0 ? { kind: 'ok', hidden: false } : { kind: 'failed', code }));
  });
}

/**
 * How many files are not committed, or why that is not known. The run's own files (`ignored`: the runs folder, the cache) are
 * left out, but only their untracked files: the cache is committed by design, and an edited cache entry changes what a run
 * replays. So one `status` counts everything outside the ignored paths, and a second, at the same time, counts the tracked
 * files inside them (`--untracked-files=no`). A third read, at the same time, looks for what the index hides from `status`
 * (`scanIndexFlags`); a file it hides makes the answer `index-flags`, whatever the count is. Submodules are read with
 * `--ignore-submodules=dirty`: the commit each one is at counts, and no git is started inside it (D346 (3b)).
 */
async function countUncommitted(
  call: (args: string[]) => Promise<Call>,
  scan: () => Promise<Scan>,
  off: string[],
  ignored: string[],
): Promise<number | GitReason> {
  const statusArgs = (untracked: 'normal' | 'no', pathspecs: string[]): string[] => [
    ...off,
    'status',
    '--porcelain=v1',
    '-z',
    `--untracked-files=${untracked}`,
    '--ignore-submodules=dirty',
    '--no-renames',
    '--',
    ...pathspecs,
  ];
  const [outside, insideTracked, flags] = await Promise.all([
    call(statusArgs('normal', [':/', ...ignored.map((p) => `:(exclude,literal)${p}`)])),
    ignored.length === 0 ? Promise.resolve<Call>({ kind: 'ok', stdout: '' }) : call(statusArgs('no', ignored.map((p) => `:(literal)${p}`))),
    scan(),
  ]);
  if (outside.kind === 'timeout' || insideTracked.kind === 'timeout' || flags.kind === 'timeout') return 'timeout';
  if (outside.kind !== 'ok' || insideTracked.kind !== 'ok' || flags.kind !== 'ok') return 'error';
  if (flags.hidden) return 'index-flags';
  const records = (stdout: string): number => stdout.split('\0').filter((record) => record !== '').length;
  return records(outside.stdout) + records(insideTracked.stdout);
}

/** '3 files are not committed; the report is marked dirty' ('1 file is not committed; ...'); null when not dirty or not known. */
export function dirtyWarning(git: RunGit | null | undefined): string | null {
  if (!git || git.dirty !== true || git.changedFiles === null) return null;
  return `${git.changedFiles} ${git.changedFiles === 1 ? 'file is' : 'files are'} not committed; the report is marked dirty`;
}
