// What a run records of its git working tree (D346): the commit, the branch, and how many files are not committed. Real
// git in temp folders; a repository whose config names commands must not get one of them run.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { chmod, mkdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { dirtyWarning, readRunGit } from '../src/provenance/git';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';

scrubGitEnv();

/** The environment every case gives, so the developer's own git config is not read (`gitEnvFor` removes GIT_CONFIG_GLOBAL). */
let env: Record<string, string | undefined>;
beforeAll(async () => {
  const home = await realpath(await makeTempDir('sj-prov-home-'));
  env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home };
});

const tracked = (repo: string): string => join(repo, 'tracked.txt');

/** A repository with one commit on `main`, which holds `tracked.txt` and what `files` adds. */
async function cleanRepo(files: Record<string, string> = {}): Promise<{ repo: string; head: string }> {
  const repo = await realpath(await makeTempDir('sj-prov-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFiles(repo, { 'tracked.txt': 'one\n', ...files });
  commitAll(repo, 'base');
  return { repo, head: git(repo, 'rev-parse', 'HEAD').trim() };
}

/** A plain git, with the caller's environment: it may exit with an error, and the cases only look for what it started. */
function plainGit(repo: string, args: string[], withEnv: NodeJS.ProcessEnv = process.env): void {
  try {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore', env: { ...withEnv, GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } });
  } catch {
    // the exit code is not what the control looks at
  }
}

/** An executable shell script in its own folder. */
async function script(body: string): Promise<string> {
  const file = join(await realpath(await makeTempDir('sj-prov-bin-')), 'run.sh');
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

/** The path of the real git, found the way a shell would. */
function realGit(): string {
  const found = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, 'git')).find((p) => existsSync(p));
  if (!found) throw new Error('no git on PATH');
  return found;
}

/** A folder to use as PATH that holds one `git`, which is the given script. */
async function binWith(body: string): Promise<string> {
  const bin = await realpath(await makeTempDir('sj-prov-path-'));
  await writeFile(join(bin, 'git'), `#!/bin/sh\n${body}\n`);
  await chmod(join(bin, 'git'), 0o755);
  return bin;
}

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
      // the script ends at once and its background sleep holds the pipe (the shape of a file system monitor that git started), so
      // `execFile` alone would call back only when the sleep ends, and a kill of the exited git changes nothing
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

describe('a repository whose config names commands', () => {
  let tick = 0;
  interface Trap {
    repo: string;
    head: string;
    marker: string;
    /** a script that makes the marker file */
    touch: string;
    /** a clean/smudge filter that makes the marker file and passes its input through */
    filter: string;
  }

  async function trapRepo(): Promise<Trap> {
    const { repo, head } = await cleanRepo();
    const marker = join(await realpath(await makeTempDir('sj-prov-marker-')), 'ran');
    return { repo, head, marker, touch: await script(`touch "${marker}"`), filter: await script(`touch "${marker}"\ncat`) };
  }

  /**
   * A tracked file with other content of the SAME length and a time stamp git has not seen: git runs a clean filter only
   * when it must hash the file again, and writes the index (which fires post-index-change) only when a stamp changed.
   */
  async function rearm(repo: string): Promise<void> {
    await writeFile(tracked(repo), 'two\n');
    tick += 1;
    const stamp = new Date(1_900_000_000_000 + tick * 60_000);
    await utimes(tracked(repo), stamp, stamp);
  }

  it.each([
    ['core.fsmonitor', 1, async (t: Trap) => void git(t.repo, 'config', 'core.fsmonitor', t.touch)],
    [
      'core.hooksPath with a post-index-change hook',
      1,
      async (t: Trap) => {
        const hooks = await realpath(await makeTempDir('sj-prov-hooks-'));
        await writeFile(join(hooks, 'post-index-change'), `#!/bin/sh\ntouch "${t.marker}"\n`);
        await chmod(join(hooks, 'post-index-change'), 0o755);
        git(t.repo, 'config', 'core.hooksPath', hooks);
      },
    ],
    [
      'filter.evil.clean, with `* filter=evil` in .gitattributes and a modified file',
      2,
      async (t: Trap) => {
        writeFiles(t.repo, { '.gitattributes': '* filter=evil\n' });
        git(t.repo, 'config', 'filter.evil.clean', t.filter);
      },
    ],
    [
      'filter.evil.process (a long-running filter) with the same attribute',
      2,
      async (t: Trap) => {
        writeFiles(t.repo, { '.gitattributes': '* filter=evil\n' });
        git(t.repo, 'config', 'filter.evil.process', t.touch);
      },
    ],
    [
      'the clean filter with filter.evil.required = true',
      2,
      async (t: Trap) => {
        writeFiles(t.repo, { '.gitattributes': '* filter=evil\n' });
        git(t.repo, 'config', 'filter.evil.clean', t.filter);
        git(t.repo, 'config', 'filter.evil.smudge', t.filter);
        git(t.repo, 'config', 'filter.evil.required', 'true');
      },
    ],
    [
      'a clean filter whose name holds a double quote and a backslash: [filter "a\\"b\\\\c"]',
      2,
      async (t: Trap) => {
        writeFiles(t.repo, { '.gitattributes': '* filter=a"b\\c\n' });
        appendFileSync(join(t.repo, '.git', 'config'), `[filter "a\\"b\\\\c"]\n\tclean = ${t.filter}\n`);
      },
    ],
  ])('%s is not run by readRunGit', async (_name, changedFiles, arm) => {
    const t = await trapRepo();
    await arm(t);
    await rearm(t.repo);
    // positive control: plain `git status` runs the trap
    plainGit(t.repo, ['status']);
    expect(existsSync(t.marker)).toBe(true);
    await rm(t.marker);
    await rearm(t.repo);

    const read = await readRunGit(t.repo, { env });

    expect(existsSync(t.marker)).toBe(false);
    expect(read).toEqual({ git: { commit: t.head, branch: 'main', dirty: true, changedFiles } });
  });

  it('a filter whose name cannot be passed with -c keeps the commit, runs no status and gives reason error', async () => {
    const t = await trapRepo();
    writeFiles(t.repo, { '.gitattributes': '* filter=a=b\n' });
    appendFileSync(join(t.repo, '.git', 'config'), `[filter "a=b"]\n\tclean = ${t.filter}\n`);
    await rearm(t.repo);
    // positive control: plain `git status` runs this filter
    plainGit(t.repo, ['status']);
    expect(existsSync(t.marker)).toBe(true);
    await rm(t.marker);
    await rearm(t.repo);

    const read = await readRunGit(t.repo, { env });

    expect(existsSync(t.marker)).toBe(false);
    expect(read).toEqual({ git: { commit: t.head, branch: 'main', dirty: null, changedFiles: null }, reason: 'error' });
  });

  it('a partial clone does not fetch: no transport command of the repository runs', async () => {
    // origin: a bare repository with one commit and uploadpack.allowFilter. repo: a clone with no checkout and no trees
    // (the commit is there, its tree is not); then the config of repo names a command for the transport
    const source = await cleanRepo();
    const parent = await realpath(await makeTempDir('sj-prov-clone-'));
    const origin = join(parent, 'origin.git');
    git(parent, 'clone', '-q', '--bare', source.repo, origin);
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    const marker = join(parent, 'ran');
    const uploadpack = await script(`touch "${marker}"\nexec git upload-pack "$@"`);
    // a clone of its own for each call: a fetch that the first one makes would leave the tree in the second
    const partialClone = (name: string): string => {
      const clone = join(parent, name);
      git(parent, 'clone', '-q', '--no-checkout', '--filter=tree:0', `file://${origin}`, clone);
      git(clone, 'config', 'remote.origin.uploadpack', uploadpack);
      git(clone, 'config', 'protocol.file.allow', 'always');
      return clone;
    };

    // positive control: plain `git status` fetches the missing tree and runs the command
    plainGit(partialClone('control'), ['status']);
    expect(existsSync(marker)).toBe(true);
    await rm(marker);

    const repo = partialClone('repo');
    const read = await readRunGit(repo, { env });

    expect(existsSync(marker)).toBe(false);
    expect(read).toMatchObject({ git: { commit: source.head, dirty: null }, reason: 'error' });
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
});
