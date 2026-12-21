// What a run records of its git working tree (D346): the commit, the branch, and how many files are not committed. Real
// git in temp folders; a repository whose config names commands must not get one of them run.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { dirtyWarning } from '../src/provenance/git';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
// the counts and flags are pinned here; the names of the files (v0.4) are pinned in provenance-git-files.test.ts
import { readRunGitCounts as readRunGit } from './read-git-counts';
import { cleanRepo, plainGit, script, realGit, binWith } from './provenance-git-shared';

scrubGitEnv();

/** The environment every case gives, so the developer's own git config is not read (`gitEnvFor` removes GIT_CONFIG_GLOBAL). */
let env: Record<string, string | undefined>;

beforeAll(async () => {
  const home = await realpath(await makeTempDir('sj-prov-home-'));
  env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home };
});

describe('readRunGit', () => {
  it('reads the commit, the branch and a clean tree', async () => {
    const { repo, head } = await cleanRepo();

    expect(await readRunGit(repo, { env })).toEqual({ git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 } });
  });

  it('counts a modified, a staged and an untracked file, and one untracked folder once', async () => {
    const { repo, head } = await cleanRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' });
    writeFiles(repo, { 'a.txt': 'changed\n', 'b.txt': 'changed\n', 'new.txt': 'n\n', 'dir/one.txt': '1\n', 'dir/two.txt': '2\n' });
    git(repo, 'add', 'b.txt');

    expect(await readRunGit(repo, { env })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 4 } });
  });

  it('does not count a file under an ignored path given in `ignore`', async () => {
    const { repo, head } = await cleanRepo();
    writeFiles(repo, { '.smokejumper/runs/x/report.json': '{}' });

    // control: without `ignore` the run's own file makes the tree dirty
    expect(await readRunGit(repo, { env })).toMatchObject({ git: { dirty: true, changedFiles: 1 } });
    expect(await readRunGit(repo, { env, ignore: ['.smokejumper/runs'] })).toEqual({
      git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 },
    });
  });

  it('counts a file next to an ignored path', async () => {
    const { repo } = await cleanRepo();
    writeFiles(repo, { '.smokejumper/runs/x/report.json': '{}', '.smokejumper/cache/y.json': '{}' });

    expect(await readRunGit(repo, { env, ignore: ['.smokejumper/runs'] })).toMatchObject({ git: { dirty: true, changedFiles: 1 } });
  });

  // the action cache is committed by design (docs/PLAN.md): an edited cache entry changes what a flow replays, so it is a change
  it.each([
    ['edited', async (repo: string) => writeFiles(repo, { '.smokejumper/cache/a.json': '{"edited":true}' })],
    ['deleted', async (repo: string) => rm(join(repo, '.smokejumper/cache/a.json'))],
    ['edited and staged', async (repo: string) => {
      writeFiles(repo, { '.smokejumper/cache/a.json': '{"edited":true}' });
      git(repo, 'add', '.smokejumper/cache/a.json');
    }],
  ])('a committed file under an ignored path that is %s counts, and the untracked files under it do not', async (_name, change) => {
    const { repo, head } = await cleanRepo({ '.smokejumper/cache/a.json': '{}' });
    await change(repo);
    writeFiles(repo, { '.smokejumper/cache/new.json': '{}', '.smokejumper/runs/x/report.json': '{}' });

    // control: without `ignore` the edit, the new cache file and the run folder are three
    expect(await readRunGit(repo, { env })).toMatchObject({ git: { dirty: true, changedFiles: 3 } });
    expect(await readRunGit(repo, { env, ignore: ['.smokejumper/runs', '.smokejumper/cache'] })).toEqual({
      git: { commit: head, branch: 'main', dirty: true, changedFiles: 1 },
    });
  });

  it('an ignored path that holds the sources leaves out their new files, and still counts an edit of a committed source', async () => {
    const { repo, head } = await cleanRepo({ 'src/main.ts': 'x\n' });
    writeFiles(repo, { 'src/main.ts': 'y\n', 'src/new.ts': 'n\n' });

    expect(await readRunGit(repo, { env })).toMatchObject({ git: { changedFiles: 2 } });
    expect(await readRunGit(repo, { env, ignore: ['src'] })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1 } });
  });

  // POSIX only: a shell script named `git`
  it.skipIf(process.platform === 'win32')('a status of the ignored paths that does not answer in time keeps the commit and gives reason timeout', async () => {
    const { repo, head } = await cleanRepo({ '.smokejumper/cache/a.json': '{}' });
    // the call that looks at tracked files under the ignored paths is the one with `--untracked-files=no`
    const bin = await binWith(`for a in "$@"; do\n  if [ "$a" = --untracked-files=no ]; then exec /bin/sleep 30; fi\ndone\nexec "${realGit()}" "$@"`);

    expect(await readRunGit(repo, { env: { ...env, PATH: bin }, ignore: ['.smokejumper/cache'], statusTimeoutMs: 200 })).toEqual({
      git: { commit: head, branch: 'main', dirty: null, changedFiles: null },
      reason: 'timeout',
    });
  });

  it('an absolute entry of `ignore` inside the folder is left out like a relative one', async () => {
    const { repo, head } = await cleanRepo();
    writeFiles(repo, { '.smokejumper/runs/x/report.json': '{}' });

    // control: without `ignore` the same tree is dirty
    expect(await readRunGit(repo, { env })).toMatchObject({ git: { dirty: true } });
    expect(await readRunGit(repo, { env, ignore: [join(repo, '.smokejumper/runs')] })).toEqual({
      git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 },
    });
  });

  it('an absolute entry of `ignore` through another name of the folder (a link) is left out too', async () => {
    const { repo } = await cleanRepo();
    writeFiles(repo, { '.smokejumper/runs/x/report.json': '{}' });
    const alias = join(await realpath(await makeTempDir('sj-prov-alias-')), 'repo-link');
    await symlink(repo, alias, 'dir');

    expect(await readRunGit(repo, { env, ignore: [join(alias, '.smokejumper/runs')] })).toMatchObject({ git: { dirty: false } });
  });

  it.each([
    ['an entry with `..` in it', '../outside'],
    ['an absolute entry outside the folder', '/an/absolute/path/elsewhere'],
    ['the folder itself', '.'],
  ])('does not take %s as a path to leave out', async (_name, entry) => {
    const { repo } = await cleanRepo();
    writeFiles(repo, { 'new.txt': 'n\n' });

    expect(await readRunGit(repo, { env, ignore: [entry] })).toMatchObject({ git: { dirty: true, changedFiles: 1 } });
  });

  it('a detached HEAD has branch null and keeps the commit', async () => {
    const { repo, head } = await cleanRepo();
    git(repo, 'checkout', '-q', '--detach');

    expect(await readRunGit(repo, { env })).toEqual({ git: { commit: head, branch: null, dirty: false, changedFiles: 0 } });
  });

  it('keeps a branch name with a control character as one plain line', async () => {
    const { repo } = await cleanRepo();
    // git refuses an ASCII control character in a ref name, and allows a C1 control and a bidi override
    git(repo, 'branch', '-m', 'main', 'x\u0085y\u202ez');

    const read = await readRunGit(repo, { env });

    expect(read.git?.branch).toBe('x yz');
  });

  it('read from a subfolder, counts a change anywhere in the repository', async () => {
    const { repo, head } = await cleanRepo({ 'sub/inner.txt': 'i\n' });
    writeFiles(repo, { 'tracked.txt': 'two\n' });

    expect(await readRunGit(join(repo, 'sub'), { env })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1 } });
  });

  it('a relative entry of `ignore` is relative to the folder that is read', async () => {
    const { repo } = await cleanRepo({ 'sub/inner.txt': 'i\n' });
    writeFiles(repo, { 'sub/out/run.json': '{}' });

    expect(await readRunGit(join(repo, 'sub'), { env })).toMatchObject({ git: { dirty: true } });
    expect(await readRunGit(join(repo, 'sub'), { env, ignore: ['out'] })).toMatchObject({ git: { dirty: false, changedFiles: 0 } });
  });

  it('GIT_CEILING_DIRECTORIES naming the repository hides it from a subfolder', async () => {
    const { repo } = await cleanRepo();
    await mkdir(join(repo, 'sub'));
    const ceiling = await realpath(repo);

    expect(await readRunGit(join(repo, 'sub'), { env })).toMatchObject({ git: { branch: 'main' } }); // control
    expect(await readRunGit(join(repo, 'sub'), { env: { ...env, GIT_CEILING_DIRECTORIES: ceiling } })).toEqual({ git: null, reason: 'not-a-repo' });
    // the folder itself is still read
    expect(await readRunGit(repo, { env: { ...env, GIT_CEILING_DIRECTORIES: ceiling } })).toMatchObject({ git: { branch: 'main' } });
  });

  describe('why nothing is known', () => {
    it('a folder that is no repository gives git null and reason not-a-repo', async () => {
      const folder = await realpath(await makeTempDir('sj-prov-plain-'));

      // the ceiling stops the search at the folder, so a repository above the temp folder cannot be found
      expect(await readRunGit(folder, { env: { ...env, GIT_CEILING_DIRECTORIES: dirname(folder) } })).toEqual({ git: null, reason: 'not-a-repo' });
    });

    it('a repository with no commit gives git null and reason no-commit', async () => {
      const repo = await realpath(await makeTempDir('sj-prov-empty-'));
      git(repo, 'init', '-q', '-b', 'main');

      expect(await readRunGit(repo, { env })).toEqual({ git: null, reason: 'no-commit' });
    });

    it('a PATH with no git in it gives git null and reason no-git', async () => {
      const { repo } = await cleanRepo();
      const empty = await realpath(await makeTempDir('sj-prov-nopath-'));

      expect(await readRunGit(repo, { env: { ...env, PATH: empty } })).toEqual({ git: null, reason: 'no-git' });
    });

    it('a git that answers `true` for nothing it was asked gives reason not-a-repo', async () => {
      const { repo } = await cleanRepo();
      const bin = await binWith('echo nonsense');

      expect(await readRunGit(repo, { env: { ...env, PATH: bin } })).toEqual({ git: null, reason: 'not-a-repo' });
    });

    it('a git that answers with a commit that is not a hash gives reason error', async () => {
      const { repo } = await cleanRepo();
      const bin = await binWith(`for a in "$@"; do case "$a" in --is-inside-work-tree) echo true; exit 0;; esac; done\necho 'not-a-hash'`);

      expect(await readRunGit(repo, { env: { ...env, PATH: bin } })).toEqual({ git: null, reason: 'error' });
    });

    // POSIX only: a shell script named `git`
    it.skipIf(process.platform === 'win32')('a git that does not answer in time gives reason timeout, and the read settles at the timeout', async () => {
      const { repo } = await cleanRepo();
      // exec: no child is left holding the pipe; the read must not wait for the sleep
      const bin = await binWith('exec /bin/sleep 30');

      // no clock is read: a read that waited for the sleep fails this test by vitest's own timeout
      expect(await readRunGit(repo, { env: { ...env, PATH: bin }, timeoutMs: 200 })).toEqual({ git: null, reason: 'timeout' });
    });

    it.skipIf(process.platform === 'win32')('a git that has exited, but left a child holding the output open, still gives reason timeout at the timeout', async () => {
      const { repo } = await cleanRepo();
      // the script ends at once and its background sleep holds the pipe (the shape of a file system monitor that git started): with
      // no timer of its own, the read gave an empty answer, which read as not-a-repo (measured on Node 24.7)
      const bin = await binWith('/bin/sleep 8 &');

      expect(await readRunGit(repo, { env: { ...env, PATH: bin }, timeoutMs: 200 })).toEqual({ git: null, reason: 'timeout' });
    });

    it.skipIf(process.platform === 'win32')('a status that does not answer in time keeps the commit and the branch', async () => {
      const { repo, head } = await cleanRepo();
      writeFiles(repo, { 'new.txt': 'n\n' });
      // every call goes to the real git, except one whose arguments hold `status` (the guards come before the subcommand)
      const bin = await binWith(`for a in "$@"; do\n  if [ "$a" = status ]; then exec /bin/sleep 30; fi\ndone\nexec "${realGit()}" "$@"`);

      expect(await readRunGit(repo, { env: { ...env, PATH: bin }, statusTimeoutMs: 200 })).toEqual({
        git: { commit: head, branch: 'main', dirty: null, changedFiles: null },
        reason: 'timeout',
      });
    });

    it.skipIf(process.platform === 'win32')('a status that fails keeps the commit and gives reason error', async () => {
      const { repo, head } = await cleanRepo();
      const bin = await binWith(`for a in "$@"; do\n  if [ "$a" = status ]; then exit 3; fi\ndone\nexec "${realGit()}" "$@"`);

      expect(await readRunGit(repo, { env: { ...env, PATH: bin } })).toEqual({
        git: { commit: head, branch: 'main', dirty: null, changedFiles: null },
        reason: 'error',
      });
    });
  });

  // POSIX only: a shell script named `git`. On Windows the same hole is a git.exe in the folder (D346 (5a)); findGit's rows stand for it.
  describe.skipIf(process.platform === 'win32')('a program named git in the folder that is read', () => {
    /** A committed repository whose root holds an executable `git` that leaves a file named `ran`; it is committed, so the tree is clean. */
    async function repoWithPlantedGit(): Promise<{ repo: string; head: string }> {
      const repo = await realpath(await makeTempDir('sj-prov-planted-'));
      git(repo, 'init', '-q', '-b', 'main');
      writeFiles(repo, { 'tracked.txt': 'one\n', git: '#!/bin/sh\ntouch "$(dirname "$0")/ran"\n' });
      await chmod(join(repo, 'git'), 0o755);
      commitAll(repo, 'base');
      return { repo, head: git(repo, 'rev-parse', 'HEAD').trim() };
    }

    // a PATH entry of `.` or an empty one means the working directory, which is the folder that is read
    it.each([
      ['a PATH entry `.`', '.'],
      ['an empty PATH entry', ''],
    ])('is not run for %s: the real git is found by its absolute path and reads the commit', async (_name, entry) => {
      const { repo, head } = await repoWithPlantedGit();
      const withEntry = { ...env, PATH: `${entry}${delimiter}${dirname(realGit())}` };
      // control: a bare `git` started in the folder with this PATH is the planted one
      execFileSync('git', [], { cwd: repo, env: withEntry });
      expect(existsSync(join(repo, 'ran'))).toBe(true);
      await rm(join(repo, 'ran'));
      // `ran` is untracked now only if it exists: the folder is clean again

      const read = await readRunGit(repo, { env: withEntry });

      expect(existsSync(join(repo, 'ran'))).toBe(false);
      expect(read).toEqual({ git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 } });
    });

    it('is not run from an absolute PATH entry inside the work tree, node_modules/.bin as npx puts it in front', async () => {
      const { repo } = await repoWithPlantedGit();
      writeFiles(repo, { 'node_modules/.bin/git': '#!/bin/sh\ntouch "$(dirname "$0")/ran"\n' });
      await chmod(join(repo, 'node_modules/.bin/git'), 0o755);
      commitAll(repo, 'a local bin');
      const head = git(repo, 'rev-parse', 'HEAD').trim();
      const withEntry = { ...env, PATH: `${join(repo, 'node_modules/.bin')}${delimiter}${dirname(realGit())}` };
      // control: a bare `git` started anywhere with this PATH is the planted one
      execFileSync('git', [], { cwd: repo, env: withEntry });
      expect(existsSync(join(repo, 'node_modules/.bin/ran'))).toBe(true);
      await rm(join(repo, 'node_modules/.bin/ran'));

      const read = await readRunGit(repo, { env: withEntry });

      expect(existsSync(join(repo, 'node_modules/.bin/ran'))).toBe(false);
      expect(read).toEqual({ git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 } });
    });

    it('is not run when the PATH names only the folder: git is not found, reason no-git', async () => {
      const { repo } = await repoWithPlantedGit();

      expect(await readRunGit(repo, { env: { ...env, PATH: '.' } })).toEqual({ git: null, reason: 'no-git' });
      expect(existsSync(join(repo, 'ran'))).toBe(false);
    });
  });

  it('ignores GIT_DIR and the GIT_CONFIG variables of the caller', async () => {
    const { repo, head } = await cleanRepo();
    const other = await cleanRepo({ 'other.txt': 'o\n' });
    const marker = join(await realpath(await makeTempDir('sj-prov-marker-')), 'ran');
    const monitor = await script(`touch "${marker}"`);
    const caller = {
      GIT_DIR: join(other.repo, '.git'),
      GIT_WORK_TREE: other.repo,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.fsmonitor',
      GIT_CONFIG_VALUE_0: monitor,
    };
    // control: git itself, given these variables, reads the other repository and runs the monitor the variables name
    plainGit(repo, ['status'], { ...process.env, ...caller });
    expect(existsSync(marker)).toBe(true);
    await rm(marker);

    const read = await readRunGit(repo, { env: { ...env, ...caller } });

    expect(read).toEqual({ git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 } });
    expect(existsSync(marker)).toBe(false);
  });
});

describe('a replace ref', () => {
  /** A repository whose HEAD is `X`, with `sub/f.txt` edited and staged, and a replace ref that makes X read as the edited tree. */
  async function replacedRepo(): Promise<{ repo: string; head: string }> {
    const { repo, head } = await cleanRepo({ 'sub/f.txt': 'one\n' });
    writeFiles(repo, { 'sub/f.txt': 'edited\n' });
    git(repo, 'add', 'sub/f.txt');
    const tree = git(repo, 'write-tree').trim();
    const replacement = git(repo, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit-tree', tree, '-m', 'y').trim();
    git(repo, 'replace', head, replacement);
    return { repo, head };
  }

  it('does not hide an edit: the commit is the real one and the tree is dirty', async () => {
    const { repo, head } = await replacedRepo();

    // control: a plain git reads HEAD through the replace ref and calls the edited tree clean; `--no-replace-objects` does not
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(git(repo, '--no-replace-objects', 'status', '--porcelain')).toBe('M  sub/f.txt\n');

    expect(await readRunGit(repo, { env })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1 } });
  });
});

describe('dirtyWarning', () => {
  it.each([
    [{ commit: 'a'.repeat(40), branch: 'main', dirty: true, changedFiles: 3 }, '3 files are not committed; the report is marked dirty'],
    [{ commit: 'a'.repeat(40), branch: 'main', dirty: true, changedFiles: 1 }, '1 file is not committed; the report is marked dirty'],
    [{ commit: 'a'.repeat(40), branch: 'main', dirty: false, changedFiles: 0 }, null],
    [{ commit: 'a'.repeat(40), branch: 'main', dirty: null, changedFiles: null }, null],
    [null, null],
    [undefined, null],
  ])('dirtyWarning(%j) is %j', (state, expected) => {
    expect(dirtyWarning(state)).toBe(expected);
  });

  // the count of the git-lfs files that were not compared is read from `git` itself, where the report keeps it too (R4-B3)
  it.each([
    [{ commit: 'a'.repeat(40), branch: 'main', dirty: true, changedFiles: 3, notCompared: 2 }, '3 files are not committed; the report is marked dirty; 2 files use git-lfs (filter=lfs) and were not compared'],
    [{ commit: 'a'.repeat(40), branch: 'main', dirty: true, changedFiles: 1, notCompared: 1 }, '1 file is not committed; the report is marked dirty; 1 file uses git-lfs (filter=lfs) and was not compared'],
    [{ commit: 'a'.repeat(40), branch: 'main', dirty: null, changedFiles: null, notCompared: 2 }, '2 files use git-lfs (filter=lfs) and were not compared; the report does not say whether the work tree is dirty'],
    [{ commit: 'a'.repeat(40), branch: 'main', dirty: null, changedFiles: null, notCompared: 1 }, '1 file uses git-lfs (filter=lfs) and was not compared; the report does not say whether the work tree is dirty'],
  ])('dirtyWarning(%j) is %j', (state, expected) => {
    expect(dirtyWarning(state)).toBe(expected);
  });
});
