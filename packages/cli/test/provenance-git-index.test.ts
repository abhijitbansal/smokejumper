// What the index and the submodules can hide from `status` (D346 (3a), (3b)): an assume-unchanged bit, or a skip-worktree bit that is
// not a sparse checkout's, on an entry makes the dirty read unknown, whether its file is there or was deleted; and the commit a
// submodule is at is part of the read, with no git started in it.
// Real git in temp folders.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
// the counts and flags are pinned here; the names of the files (v0.4) are pinned in provenance-git-files.test.ts
import { readRunGitCounts as readRunGit } from './read-git-counts';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';

scrubGitEnv();

let env: Record<string, string | undefined>;
beforeAll(async () => {
  const home = await realpath(await makeTempDir('sj-prov-index-home-'));
  env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home };
});

async function cleanRepo(files: Record<string, string> = {}): Promise<{ repo: string; head: string }> {
  const repo = await realpath(await makeTempDir('sj-prov-index-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFiles(repo, { 'tracked.txt': 'one\n', ...files });
  commitAll(repo, 'base');
  return { repo, head: git(repo, 'rev-parse', 'HEAD').trim() };
}

function realGit(): string {
  const found = (process.env.PATH ?? '').split(delimiter).filter((d) => d !== '' && d !== '.').map((d) => join(d, 'git')).find((p) => existsSync(p));
  if (!found) throw new Error('no git on PATH');
  return found;
}

/** A folder to use as PATH that holds one `git`, which is the given script. */
async function binWith(body: string): Promise<string> {
  const bin = await realpath(await makeTempDir('sj-prov-index-path-'));
  await writeFile(join(bin, 'git'), `#!/bin/sh\n${body}\n`);
  await chmod(join(bin, 'git'), 0o755);
  return bin;
}

const unknown = (head: string, reason: string) => ({ git: { commit: head, branch: 'main', dirty: null, changedFiles: null }, reason });
const dirtyOf = (head: string, changedFiles: number) => ({ git: { commit: head, branch: 'main', dirty: true, changedFiles } });
const cleanOf = (head: string) => ({ git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 } });

describe('an index bit that hides an edit from status', () => {
  // [name, how the bit is set, the tag `ls-files -v` shows for it]
  const BITS: Array<[string, string[], string]> = [
    ['assume-unchanged', ['update-index', '--assume-unchanged'], 'h'],
    ['skip-worktree', ['update-index', '--skip-worktree'], 'S'],
    // with both bits `ls-files -v` shows the assume-unchanged tag (measured on git 2.54.0)
    ['assume-unchanged and skip-worktree', ['update-index', '--assume-unchanged', '--skip-worktree'], 'h'],
  ];

  it.each(BITS)('%s on an edited tracked file gives dirty null with reason index-flags, and keeps the commit', async (_name, setBit, tag) => {
    const { repo, head } = await cleanRepo();
    git(repo, ...setBit, 'tracked.txt');
    writeFiles(repo, { 'tracked.txt': 'edited\n' });
    // control: a plain git sees nothing, because of the bit; with the bit cleared the same edit is one changed file
    expect(git(repo, 'ls-files', '-v', '--', 'tracked.txt')).toBe(`${tag} tracked.txt\n`);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    // two calls: in one call git clears only the first of the two
    git(repo, 'update-index', '--no-assume-unchanged', 'tracked.txt');
    git(repo, 'update-index', '--no-skip-worktree', 'tracked.txt');
    expect(git(repo, 'status', '--porcelain')).toBe(' M tracked.txt\n');
    expect(await readRunGit(repo, { env })).toEqual(dirtyOf(head, 1));

    git(repo, ...setBit, 'tracked.txt');
    expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));
  });

  it('a flagged file that was not edited is unknown too: the bit hides whatever is there, and the read does not guess', async () => {
    const { repo, head } = await cleanRepo();
    git(repo, 'update-index', '--assume-unchanged', 'tracked.txt');

    expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));
  });

  it('a flagged file whose name is not ASCII is found: the name is used as the bytes git wrote', async () => {
    const { repo, head } = await cleanRepo({ 'dír/é ü.txt': 'one\n' });
    git(repo, 'update-index', '--assume-unchanged', 'dír/é ü.txt');
    writeFiles(repo, { 'dír/é ü.txt': 'edited\n' });

    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));
  });

  it('is found from a subfolder, for a flagged file that is outside it', async () => {
    const { repo, head } = await cleanRepo({ 'sub/inner.txt': 'x\n' });
    git(repo, 'update-index', '--skip-worktree', 'tracked.txt');
    writeFiles(repo, { 'tracked.txt': 'edited\n' });

    // control: from the root the same tree is unknown
    expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));
    expect(await readRunGit(join(repo, 'sub'), { env })).toEqual(unknown(head, 'index-flags'));
  });

  it('a skip-worktree entry with no file is a sparse checkout and not a hidden edit; in a sparse checkout git itself clears the bit of a file that is there, so the edit is counted', async () => {
    const { repo, head } = await cleanRepo({ 'a/x.txt': 'x\n', 'b/y.txt': 'y\n' });
    git(repo, 'sparse-checkout', 'set', '--cone', 'a');
    // control: git left b/y.txt out of the folder and marked it
    expect(existsSync(join(repo, 'b', 'y.txt'))).toBe(false);
    expect(git(repo, 'ls-files', '-v', '--', 'b/y.txt')).toBe('S b/y.txt\n');

    expect(await readRunGit(repo, { env })).toEqual(cleanOf(head));

    // the same entry with its file present: with core.sparseCheckout on, git reads the entry as not skipped (even `ls-files` in a
    // read-only call does), so status sees the edit and nothing is hidden
    writeFiles(repo, { 'b/y.txt': 'edited\n' });
    expect(git(repo, '--no-optional-locks', 'ls-files', '-v', '--', 'b/y.txt')).toBe('H b/y.txt\n');
    expect(await readRunGit(repo, { env })).toEqual(dirtyOf(head, 1));
  });

  describe('a flagged entry whose file was removed (D346 (3a))', () => {
    it('skip-worktree, in a folder that is not a sparse checkout, is a hidden deletion: unknown', async () => {
      const { repo, head } = await cleanRepo({ 'gone.txt': 'g\n' });
      git(repo, 'update-index', '--skip-worktree', 'gone.txt');
      await rm(join(repo, 'gone.txt'));

      // control: nothing says this is a sparse checkout, and status does not report the deletion
      expect(git(repo, 'config', '--bool', '--default', 'false', 'core.sparseCheckout')).toBe('false\n');
      expect(git(repo, 'ls-files', '-v', '--', 'gone.txt')).toBe('S gone.txt\n');
      expect(git(repo, 'status', '--porcelain')).toBe('');
      expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));
    });

    it('assume-unchanged is a hidden deletion: git never removes such a file, so a missing one was deleted by hand', async () => {
      const { repo, head } = await cleanRepo({ 'gone.txt': 'g\n' });
      await rm(join(repo, 'gone.txt'));
      // control: without the bit the deletion is one changed file
      expect(git(repo, 'status', '--porcelain')).toBe(' D gone.txt\n');
      expect(await readRunGit(repo, { env })).toEqual(dirtyOf(head, 1));

      git(repo, 'update-index', '--assume-unchanged', 'gone.txt');
      expect(git(repo, 'ls-files', '-v', '--', 'gone.txt')).toBe('h gone.txt\n');
      expect(git(repo, 'status', '--porcelain')).toBe('');
      expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));
    });

    it('with core.ignoreStat on, a deleted tracked file is unknown: git add marked every file assume-unchanged', async () => {
      const repo = await realpath(await makeTempDir('sj-prov-ignorestat-'));
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'config', 'core.ignoreStat', 'true');
      writeFiles(repo, { 'tracked.txt': 'one\n' });
      commitAll(repo, 'base');
      const head = git(repo, 'rev-parse', 'HEAD').trim();
      await rm(join(repo, 'tracked.txt'));

      // control: git marked the file itself, and does not report the deletion
      expect(git(repo, 'ls-files', '-v')).toBe('h tracked.txt\n');
      expect(git(repo, 'status', '--porcelain')).toBe('');
      expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));

      // control: the same deletion with the bit cleared is one changed file
      git(repo, 'update-index', '--no-assume-unchanged', 'tracked.txt');
      expect(git(repo, 'status', '--porcelain')).toBe(' D tracked.txt\n');
      expect(await readRunGit(repo, { env })).toEqual(dirtyOf(head, 1));
    });

    it('assume-unchanged in a sparse checkout, for an entry outside the cone, is unknown too (the lower-case tag counts whether the file is there or not)', async () => {
      const { repo, head } = await cleanRepo({ 'a/x.txt': 'x\n', 'b/y.txt': 'y\n' });
      git(repo, 'sparse-checkout', 'set', '--cone', 'a');
      expect(git(repo, 'config', '--bool', 'core.sparseCheckout')).toBe('true\n');
      expect(await readRunGit(repo, { env })).toEqual(cleanOf(head));

      git(repo, 'update-index', '--assume-unchanged', 'b/y.txt');
      // both bits: the tag is the lower-case one of the skip-worktree tag
      expect(git(repo, 'ls-files', '-v', '--', 'b/y.txt')).toBe('s b/y.txt\n');
      expect(existsSync(join(repo, 'b', 'y.txt'))).toBe(false);
      expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));
    });

    // POSIX only, and not as root: a folder nobody may search
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a file that cannot be looked at (not ENOENT) is not taken for gone, also in a sparse checkout', async () => {
      const { repo, head } = await cleanRepo({ 'a/x.txt': 'x\n', 'locked/f.txt': 'f\n' });
      git(repo, 'sparse-checkout', 'set', '--cone', 'a');
      expect(git(repo, 'ls-files', '-v', '--', 'locked/f.txt')).toBe('S locked/f.txt\n');
      // control: with the folder gone, a sparse checkout is clean
      expect(await readRunGit(repo, { env })).toEqual(cleanOf(head));

      await mkdir(join(repo, 'locked'));
      await chmod(join(repo, 'locked'), 0o000);
      try {
        expect(await readRunGit(repo, { env })).toEqual(unknown(head, 'index-flags'));
      } finally {
        await chmod(join(repo, 'locked'), 0o755);
      }
    });
  });

  it('a tree whose files carry no bit is read as before, edits counted (control for every row above)', async () => {
    const { repo, head } = await cleanRepo({ 'a.txt': 'a\n' });
    writeFiles(repo, { 'a.txt': 'edited\n', 'new.txt': 'n\n' });

    expect(await readRunGit(repo, { env })).toEqual(dirtyOf(head, 2));
  });

  describe('what the listing of the index costs', () => {
    // POSIX only: a shell script named `git`, which forwards every call but `ls-files` to the real one
    const skip = process.platform === 'win32';
    const forwarding = (onLsFiles: string): string =>
      `for a in "$@"; do\n  if [ "$a" = ls-files ]; then\n${onLsFiles}\n  fi\ndone\nexec "${realGit()}" "$@"`;
    /** a node program that writes `count` records of about 40 bytes, each ended by a NUL, then the record `last` */
    const records = (count: number, last: string): string =>
      `exec "${process.execPath}" -e 'const b = "H some/long/directory/name/file-"; for (let i = 0; i < ${count}; i += 1) process.stdout.write(b + i + ".txt\\0"); process.stdout.write("${last}\\0");'`;

    it.skipIf(skip)('a listing of 12 MB, past the 8 MiB a call may answer with, is read as it comes: no error, and a clean tree reads clean', async () => {
      const { repo, head } = await cleanRepo();
      const bin = await binWith(forwarding(records(300_000, 'H tracked.txt')));

      expect(await readRunGit(repo, { env: { ...env, PATH: bin } })).toEqual(cleanOf(head));
    });

    it.skipIf(skip)('a flagged file in the last record of a listing of 12 MB is found', async () => {
      const { repo, head } = await cleanRepo();
      const bin = await binWith(forwarding(records(300_000, 'S tracked.txt')));

      expect(await readRunGit(repo, { env: { ...env, PATH: bin } })).toEqual(unknown(head, 'index-flags'));
    });

    it.skipIf(skip)('a listing that does not answer in time keeps the commit and gives reason timeout', async () => {
      const { repo, head } = await cleanRepo();
      const bin = await binWith(forwarding('    exec /bin/sleep 30'));

      expect(await readRunGit(repo, { env: { ...env, PATH: bin }, statusTimeoutMs: 200 })).toEqual(unknown(head, 'timeout'));
    });

    /** a `git` that answers the read of core.sparseCheckout with `onRead`, and forwards every other call */
    const forwardingSparseRead = (onRead: string): string =>
      `for a in "$@"; do\n  if [ "$a" = core.sparseCheckout ]; then\n${onRead}\n  fi\ndone\nexec "${realGit()}" "$@"`;

    it.skipIf(skip)('a read of core.sparseCheckout that fails keeps the commit and gives reason error', async () => {
      const { repo, head } = await cleanRepo();
      const bin = await binWith(forwardingSparseRead('    exit 3'));

      expect(await readRunGit(repo, { env: { ...env, PATH: bin } })).toEqual(unknown(head, 'error'));
    });

    it.skipIf(skip)('a read of core.sparseCheckout that does not answer in time keeps the commit and gives reason timeout', async () => {
      const { repo, head } = await cleanRepo();
      const bin = await binWith(forwardingSparseRead('    exec /bin/sleep 30'));

      expect(await readRunGit(repo, { env: { ...env, PATH: bin }, timeoutMs: 1_000 })).toEqual(unknown(head, 'timeout'));
    });

    it.skipIf(skip)('a read of core.sparseCheckout that says "not set" (exit 1) is not a failure (control for the two rows above)', async () => {
      const { repo, head } = await cleanRepo();
      const bin = await binWith(forwardingSparseRead('    exit 1'));

      expect(await readRunGit(repo, { env: { ...env, PATH: bin } })).toEqual(cleanOf(head));
    });

    it.skipIf(skip)('a listing that fails keeps the commit and gives reason error', async () => {
      const { repo, head } = await cleanRepo();
      const bin = await binWith(forwarding('    exit 3'));

      expect(await readRunGit(repo, { env: { ...env, PATH: bin } })).toEqual(unknown(head, 'error'));
    });
  });
});

describe('a submodule', () => {
  /** A repository with the submodule `sub` at its second commit, and the commit of its first. */
  async function withSubmodule(): Promise<{ repo: string; head: string; first: string; second: string; root: string }> {
    const root = await realpath(await makeTempDir('sj-prov-submodule-'));
    const source = join(root, 'source');
    await mkdir(source);
    git(source, 'init', '-q', '-b', 'main');
    writeFiles(source, { 'a.txt': 'a\n' });
    commitAll(source, 'one');
    const first = git(source, 'rev-parse', 'HEAD').trim();
    writeFiles(source, { 'b.txt': 'b\n' });
    commitAll(source, 'two');
    const second = git(source, 'rev-parse', 'HEAD').trim();
    const repo = join(root, 'repo');
    await mkdir(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFiles(repo, { 'tracked.txt': 'one\n' });
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'sub');
    commitAll(repo, 'with a submodule');
    return { repo, head: git(repo, 'rev-parse', 'HEAD').trim(), first, second, root };
  }

  it('reads clean when it is at the commit the repository records (control for the rows below)', async () => {
    const { repo, head } = await withSubmodule();

    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(await readRunGit(repo, { env })).toEqual(cleanOf(head));
  });

  it('a staged bump of its commit reads dirty', async () => {
    const { repo, head, first } = await withSubmodule();
    git(join(repo, 'sub'), 'checkout', '-q', first);
    git(repo, 'add', 'sub');

    // control: git says so, unless it is told to ignore submodules
    expect(git(repo, 'status', '--porcelain')).toBe('M  sub\n');
    expect(git(repo, 'status', '--porcelain', '--ignore-submodules=all')).toBe('');
    expect(await readRunGit(repo, { env })).toEqual(dirtyOf(head, 1));
  });

  it('checked out at another commit than the repository records, it reads dirty', async () => {
    const { repo, head, first } = await withSubmodule();
    git(join(repo, 'sub'), 'checkout', '-q', first);

    expect(git(repo, 'status', '--porcelain')).toBe(' M sub\n');
    expect(git(repo, 'status', '--porcelain', '--ignore-submodules=all')).toBe('');
    expect(await readRunGit(repo, { env })).toEqual(dirtyOf(head, 1));
  });

  it('one that is not checked out (a clone without --recurse-submodules) reads clean', async () => {
    const { repo, root } = await withSubmodule();
    const clone = join(root, 'clone');
    git(root, '-c', 'protocol.file.allow=always', 'clone', '-q', repo, clone);

    expect(existsSync(join(clone, 'sub', 'a.txt'))).toBe(false);
    expect(git(clone, 'status', '--porcelain')).toBe('');
    expect(await readRunGit(clone, { env })).toMatchObject({ git: { dirty: false, changedFiles: 0 } });
  });

  it('an uncommitted edit inside it is not counted: git is not started in the submodule, so what it holds is a residual (D346 (6))', async () => {
    const { repo, head } = await withSubmodule();
    writeFiles(join(repo, 'sub'), { 'a.txt': 'edited\n' });

    // control: git with the default setting looks inside and says so
    expect(git(repo, 'status', '--porcelain')).toBe(' M sub\n');
    expect(await readRunGit(repo, { env })).toEqual(cleanOf(head));
  });

  it('starts no git of its own, in the submodule or anywhere: its trace holds no child process', async () => {
    const { repo, head, first } = await withSubmodule();
    git(join(repo, 'sub'), 'checkout', '-q', first);
    const trace = join(await realpath(await makeTempDir('sj-prov-trace-')), 'trace.json');
    const childStarts = (file: string): string[] =>
      readFileSync(file, 'utf8').trim().split('\n').flatMap((line) => {
        const event = JSON.parse(line) as { event?: string; argv?: string[] };
        return event.event === 'child_start' ? [(event.argv ?? []).slice(0, 3).join(' ')] : [];
      });

    // control: git told to look inside the submodule (`--ignore-submodules=none`) starts a `git status` in it, and the trace says so
    execFileSync('git', ['--no-optional-locks', 'status', '--porcelain', '--ignore-submodules=none'], { cwd: repo, env: { ...process.env, GIT_TRACE2_EVENT: trace, GIT_CONFIG_GLOBAL: '/dev/null' } });
    expect(childStarts(trace).length).toBeGreaterThan(0);
    await rm(trace);

    expect(await readRunGit(repo, { env: { ...env, GIT_TRACE2_EVENT: trace } })).toEqual(dirtyOf(head, 1));
    expect(existsSync(trace)).toBe(true);
    expect(childStarts(trace)).toEqual([]);
  });

  // POSIX only: a shell script as the monitor
  it.skipIf(process.platform === 'win32')('a command named in the config of the submodule is not run', async () => {
    const { repo, head, first, root } = await withSubmodule();
    const marker = join(root, 'ran-in-submodule');
    const monitor = join(root, 'monitor.sh');
    await writeFile(monitor, `#!/bin/sh\ntouch "${marker}"\n`);
    await chmod(monitor, 0o755);
    git(join(repo, 'sub'), 'config', 'core.fsmonitor', monitor);
    // control: git, run in the submodule, does run the command its config names (this checkout is that run)
    git(join(repo, 'sub'), 'checkout', '-q', first);
    expect(existsSync(marker)).toBe(true);
    await rm(marker);

    expect(await readRunGit(repo, { env })).toEqual(dirtyOf(head, 1));
    expect(existsSync(marker)).toBe(false);
  });
});
