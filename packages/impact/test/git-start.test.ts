// How @smokejumper/impact starts git (D346 (5a), (11)): the same way the rest of the product does. By the absolute path of the git on
// PATH, never a program named git in the project folder, and with no command from the repository's config. Real git in temp folders;
// POSIX only (the planted program and the monitor are shell scripts).
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, rmSync, symlinkSync, utimesSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gitEnvFor } from '@smokejumper/spec';
import { collectChanges, getChangedFiles } from '../src/git';
import { listProjectFiles } from '../src/graph';
import { commitAll, git, initRepo, makeTempDir, removeTempDirs, scrubGitEnv, writeFile } from './helpers';

scrubGitEnv();

const POSIX = process.platform !== 'win32';

afterEach(() => {
  vi.unstubAllEnvs();
  removeTempDirs();
});

/** The folder that holds the real git, found the way a shell would. */
function realGitDir(): string {
  const dir = (process.env.PATH ?? '').split(delimiter).filter((d) => d !== '' && d !== '.').find((d) => existsSync(join(d, 'git')));
  if (!dir) throw new Error('no git on PATH');
  return dir;
}

/** A committed repository whose folder holds a program named `git` that leaves the file `ran` beside it, and a file git ignores. */
function plantedRepo(): string {
  const dir = makeTempDir('sj-impact-planted-');
  initRepo(dir);
  writeFile(dir, '.gitignore', 'ignored.txt\n');
  writeFile(dir, 'a.txt', 'one\n');
  writeFile(dir, 'git', '#!/bin/sh\ntouch "$(dirname "$0")/ran"\nexit 1\n');
  chmodSync(join(dir, 'git'), 0o755);
  commitAll(dir, 'base');
  writeFile(dir, 'ignored.txt', 'x\n');
  return dir;
}

/** PATH with an entry `.` in front: on POSIX that entry is the working directory of the child. */
const pathWithDot = (): string => `.${delimiter}${realGitDir()}`;

describe.skipIf(!POSIX)('a program named git in the project folder', () => {
  it('is what a bare `git` started there runs under this PATH (control for the rows below)', () => {
    const dir = plantedRepo();
    try {
      execFileSync('git', ['--version'], { cwd: dir, env: { PATH: pathWithDot() }, stdio: 'ignore' });
    } catch {
      // the planted program exits 1: what the control looks at is the file it leaves
    }
    expect(existsSync(join(dir, 'ran'))).toBe(true);
  });

  it('is never run by the changed-file list, which still answers from the real git', async () => {
    const dir = plantedRepo();
    writeFile(dir, 'a.txt', 'edited\n');
    vi.stubEnv('PATH', pathWithDot());

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([{ path: 'a.txt', status: 'M' }]);
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });

  it('is never run by the file listing, which still answers from the real git: the ignored file is left out', () => {
    const dir = plantedRepo();
    vi.stubEnv('PATH', pathWithDot());

    // the folder walk that a failed git falls back to would list ignored.txt too (the next row)
    expect(listProjectFiles(dir)).toEqual(['.gitignore', 'a.txt', 'git']);
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });

  it('is never run when PATH holds an empty entry either', async () => {
    const dir = plantedRepo();
    writeFile(dir, 'a.txt', 'edited\n');
    vi.stubEnv('PATH', `${delimiter}${realGitDir()}`);

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([{ path: 'a.txt', status: 'M' }]);
    expect(listProjectFiles(dir)).toEqual(['.gitignore', 'a.txt', 'git']);
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });

  it('is never run from an absolute PATH entry inside the work tree, node_modules/.bin as npx puts it in front', async () => {
    const dir = plantedRepo();
    const bin = join(dir, 'node_modules', '.bin');
    writeFile(dir, 'node_modules/.bin/git', '#!/bin/sh\ntouch "$(dirname "$0")/ran"\nexit 1\n');
    chmodSync(join(bin, 'git'), 0o755);
    writeFile(dir, '.gitignore', 'ignored.txt\nnode_modules/\n');
    commitAll(dir, 'ignore node_modules');
    writeFile(dir, 'a.txt', 'edited\n');
    const path = `${bin}${delimiter}${realGitDir()}`;
    // control: a bare `git` started there with this PATH is the planted one
    try {
      execFileSync('git', ['--version'], { cwd: dir, env: { PATH: path }, stdio: 'ignore' });
    } catch {
      // the planted program exits 1: what the control looks at is the file it leaves
    }
    expect(existsSync(join(bin, 'ran'))).toBe(true);
    rmSync(join(bin, 'ran'));
    vi.stubEnv('PATH', path);

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([{ path: 'a.txt', status: 'M' }]);
    expect(listProjectFiles(dir)).toEqual(['.gitignore', 'a.txt', 'git']);
    expect(existsSync(join(bin, 'ran'))).toBe(false);
  });

  it('is not a git to fall back to: with no git in an absolute PATH entry the changed-file list fails with a git error and the listing walks the folder', async () => {
    const dir = plantedRepo();
    vi.stubEnv('PATH', '.');

    await expect(getChangedFiles(dir, 'HEAD')).rejects.toMatchObject({ name: 'GitError', exitCode: null });
    expect(listProjectFiles(dir)).toEqual(['.gitignore', 'a.txt', 'git', 'ignored.txt']);
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });
});

describe.skipIf(!POSIX)('a command named in the config of the repository', () => {
  /** A committed repository whose config names a file system monitor that leaves `marker` (both outside the work tree). */
  function monitoredRepo(): { dir: string; marker: string } {
    const dir = makeTempDir('sj-impact-monitor-');
    initRepo(dir);
    writeFile(dir, 'a.txt', 'one\n');
    commitAll(dir, 'base');
    const side = makeTempDir('sj-impact-monitor-side-');
    const marker = join(side, 'ran');
    writeFile(side, 'monitor.sh', `#!/bin/sh\ntouch "${marker}"\n`);
    chmodSync(join(side, 'monitor.sh'), 0o755);
    git(dir, 'config', 'core.fsmonitor', join(side, 'monitor.sh'));
    return { dir, marker };
  }

  it('is not run by the changed-file list (control: a plain `git diff HEAD` runs it)', async () => {
    const { dir, marker } = monitoredRepo();
    writeFile(dir, 'a.txt', 'edited\n');
    execFileSync('git', ['diff', 'HEAD'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([{ path: 'a.txt', status: 'M' }]);
    expect(existsSync(marker)).toBe(false);
  });

  it('a filter of the repository is not run by the changed-file list, and the edited file it covers is a change: it is not named lfs (control: a plain `git diff HEAD` hashes the edited file through it)', async () => {
    const dir = makeTempDir('sj-impact-filter-');
    initRepo(dir);
    writeFile(dir, '.gitattributes', '* filter=probe\n');
    writeFile(dir, 'a.txt', 'one\n');
    commitAll(dir, 'base');
    const side = makeTempDir('sj-impact-filter-side-');
    const marker = join(side, 'ran');
    writeFile(side, 'clean.sh', `#!/bin/sh\ntouch "${marker}"\ncat\n`);
    chmodSync(join(side, 'clean.sh'), 0o755);
    git(dir, 'config', 'filter.probe.clean', join(side, 'clean.sh'));
    writeFile(dir, 'a.txt', 'edited\n');
    execFileSync('git', ['diff', 'HEAD'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [{ path: 'a.txt', status: 'M' }], notCompared: [] });
    expect(existsSync(marker)).toBe(false);
  });

  it('a filter whose name cannot be passed with -c makes the changed-file list a git error, and the filter is not run', async () => {
    const dir = makeTempDir('sj-impact-filter-name-');
    initRepo(dir);
    writeFile(dir, 'a.txt', 'one\n');
    commitAll(dir, 'base');
    const side = makeTempDir('sj-impact-filter-name-side-');
    const marker = join(side, 'ran');
    writeFile(side, 'clean.sh', `#!/bin/sh\ntouch "${marker}"\ncat\n`);
    chmodSync(join(side, 'clean.sh'), 0o755);
    writeFile(dir, '.gitattributes', '* filter=a=b\n');
    appendFileSync(join(dir, '.git', 'config'), `[filter "a=b"]\n\tclean = ${join(side, 'clean.sh')}\n`);
    writeFile(dir, 'a.txt', 'edited\n');
    execFileSync('git', ['diff', 'HEAD'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    await expect(getChangedFiles(dir, 'HEAD')).rejects.toMatchObject({
      name: 'GitError',
      exitCode: null,
      message: expect.stringContaining('a filter of the repository has a name that cannot be switched off'),
    });
    expect(existsSync(marker)).toBe(false);
  });

  it('is not run by the file listing (control: a plain `git ls-files -co` runs it)', () => {
    const { dir, marker } = monitoredRepo();
    execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    expect(listProjectFiles(dir)).toEqual(['a.txt']);
    expect(existsSync(marker)).toBe(false);
  });
});

/** A marker-making clean filter in its own folder: `{ script, marker }`. */
function markerFilter(): { script: string; marker: string } {
  const side = makeTempDir('sj-impact-side-');
  const marker = join(side, 'ran');
  writeFile(side, 'clean.sh', `#!/bin/sh\ntouch "${marker}"\ncat\n`);
  chmodSync(join(side, 'clean.sh'), 0o755);
  return { script: join(side, 'clean.sh'), marker };
}

describe.skipIf(!POSIX)('a filter named in the config of a submodule', () => {
  /**
   * A repository with the submodule `sub` (its `.gitattributes` is `* filter=subprobe`). The filter is set in the config of the
   * submodule, which lives in `<repository>/.git/modules/sub/config`, once `before` has run (a commit in the submodule must not
   * run it), and `f.txt` of the submodule is then edited to text of the same size with another time stamp, so git must hash it to
   * know whether it changed, and hashing runs the filter. A size that differs is an answer by itself: git then runs the filter only
   * when the time stamps happen to be too close to trust, and the controls below failed now and then.
   */
  function submoduleRepo(before: (dir: string) => void = () => undefined): { dir: string; marker: string } {
    const source = makeTempDir('sj-impact-sub-src-');
    initRepo(source);
    writeFile(source, '.gitattributes', '* filter=subprobe\n');
    writeFile(source, 'f.txt', 'one\n');
    commitAll(source, 'sub');
    const dir = makeTempDir('sj-impact-sub-');
    initRepo(dir);
    writeFile(dir, 'a.txt', 'one\n');
    commitAll(dir, 'base');
    git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'sub');
    commitAll(dir, 'add the submodule');
    before(dir);
    const { script, marker } = markerFilter();
    git(join(dir, 'sub'), 'config', 'filter.subprobe.clean', script);
    writeFile(dir, 'sub/f.txt', 'two\n');
    utimesSync(join(dir, 'sub/f.txt'), new Date(2001, 0, 1), new Date(2001, 0, 1));
    return { dir, marker };
  }

  it('is not run by the changed-file list, which no longer counts an edit inside the submodule (control: a plain `git diff HEAD` runs it)', async () => {
    const { dir, marker } = submoduleRepo();
    execFileSync('git', ['diff', 'HEAD'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([]);
    expect(existsSync(marker)).toBe(false);
  });

  it('is not run when the submodule is at another commit than the repository records, which is still a change (control: the plain command runs it)', async () => {
    const { dir, marker } = submoduleRepo((repo) => {
      writeFile(repo, 'sub/g.txt', 'two\n');
      commitAll(join(repo, 'sub'), 'next');
      git(repo, 'add', 'sub');
    });
    execFileSync('git', ['diff', 'HEAD'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([{ path: 'sub', status: 'M' }]);
    expect(existsSync(marker)).toBe(false);
  });
});

describe.skipIf(!POSIX)('a filter of any config', () => {
  // `tr` stands for git-lfs: the clean filter turns the file into what the repository stores, so an unedited file whose time stamp
  // changed hashes to the stored blob only through the filter. Every filter is switched off, so git hashes such a file raw. The
  // owner's ruling of 2026-12-20 (D346 (6)): a file whose filter is named `lfs` is left out of the change set and named in
  // `notCompared`; a file of any other filter is a change, so a filter a repository plants can only widen a run. The bare name `tr` is
  // looked up on PATH, as `git-lfs` is. A control reads no system config (`GIT_CONFIG_NOSYSTEM`) and a global config of its own, so a
  // git-lfs installed on the machine (whose `filter.lfs.process` would win over `clean`) does not change what it sees.
  const driver = (name: string): string => `[filter "${name}"]\n\tclean = tr a-z A-Z\n\tsmudge = tr A-Z a-z\n`;
  const filterOff = (name: string): string[] => ['clean', 'smudge', 'process'].flatMap((key) => ['-c', `filter.${name}.${key}=`]);
  let stamp = 0;

  /** A new time stamp on a file, with the content unchanged. */
  function touch(file: string): void {
    stamp += 1;
    const time = new Date(1_900_000_000_000 + stamp * 60_000);
    utimesSync(file, time, time);
  }

  /** The environment of a git that reads the global config of `home`, and nothing else the developer has. */
  function homeEnv(home: string, path = process.env.PATH): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: path, HOME: home, XDG_CONFIG_HOME: join(home, 'xdg'), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
    delete env.GIT_CONFIG_GLOBAL;
    return env;
  }

  /** A plain git under `env` (no guards); its exit code is not what a control looks at. */
  function plainGit(env: NodeJS.ProcessEnv, cwd: string, ...args: string[]): string {
    try {
      return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  }

  /**
   * A repository committed with the filter `name` (`lfs` unless given) in the global config, or in the repository's own config when
   * `local` is set: `a.bin` goes through the filter; `extra` is what else is committed (a planted program of a hostile clone is
   * committed too). HOME is stubbed for the code under test.
   */
  function filteredRepo(extra: Record<string, string> = {}, local = false, name = 'lfs'): { home: string; dir: string } {
    const home = makeTempDir('sj-impact-home-');
    writeFile(home, '.gitconfig', local ? '' : driver(name));
    vi.stubEnv('HOME', home);
    vi.stubEnv('XDG_CONFIG_HOME', join(home, 'xdg'));
    const dir = makeTempDir('sj-impact-filter-any-');
    initRepo(dir);
    if (local) {
      git(dir, 'config', `filter.${name}.clean`, 'tr a-z A-Z');
      git(dir, 'config', `filter.${name}.smudge`, 'tr A-Z a-z');
    }
    writeFile(dir, '.gitattributes', `*.bin filter=${name}\n`);
    writeFile(dir, 'a.bin', 'hello\n');
    for (const [rel, content] of Object.entries(extra)) writeFile(dir, rel, content);
    for (const rel of Object.keys(extra)) if (rel.endsWith('tr')) chmodSync(join(dir, rel), 0o755);
    plainGit(homeEnv(home), dir, 'add', '-A');
    plainGit(homeEnv(home), dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'base');
    return { home, dir };
  }

  /** A program named `tr` that leaves `marker` and then runs the real one. */
  const plantedTr = (marker: string): string => `#!/bin/sh\ntouch "${marker}"\nexec /usr/bin/tr "$@"\n`;

  it.each([
    ['`.`', 'tr', (_dir: string) => '.'],
    ['a relative entry `bin`', 'bin/tr', (_dir: string) => 'bin'],
    ['the absolute entry node_modules/.bin of the project (npx, pnpm exec)', 'node_modules/.bin/tr', (dir: string) => join(dir, 'node_modules', '.bin')],
  ])(
    'a global filter named by a bare program name never runs a program the project plants on the PATH entry %s (controls: plain git runs it; under the PATH gitEnvFor gives, plain git with the filter on does not)',
    async (_name, plantAt, entryOf) => {
      const marker = join(makeTempDir('sj-impact-planted-'), 'ran');
      const { home, dir } = filteredRepo({ [plantAt]: plantedTr(marker) }, false, 'upper');
      const path = `${entryOf(dir)}${delimiter}${process.env.PATH ?? ''}`;
      touch(join(dir, 'a.bin'));
      plainGit(homeEnv(home, path), dir, '--no-optional-locks', 'diff', '--name-status', 'HEAD');
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);
      touch(join(dir, 'a.bin'));
      // this call throws rather than read as '' when git does not start, so the control cannot pass on a git that never ran
      const guarded = execFileSync('git', ['--no-optional-locks', 'diff', '--name-status', 'HEAD'], { cwd: dir, env: gitEnvFor(homeEnv(home, path), dir), encoding: 'utf8' });
      expect(guarded).toBe('');
      expect(existsSync(marker)).toBe(false);
      touch(join(dir, 'a.bin'));
      vi.stubEnv('PATH', path);

      // `upper` is not lfs: the touched file, hashed raw, is a change
      expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [{ path: 'a.bin', status: 'M' }], notCompared: [] });
      expect(existsSync(marker)).toBe(false);
    },
  );

  it('a global git-lfs filter is never started, so an lfs.extension command of the repository config never runs (control: plain git starts both)', async () => {
    // a stand-in for git-lfs (the real one is not installed here): its clean runs what lfs.extension.probe.clean of the config names,
    // as git-lfs runs its extensions, and leaves a marker of its own. It lives outside the project, as an installed git-lfs does.
    const side = makeTempDir('sj-impact-lfs-');
    const lfsRan = join(side, 'lfs-ran');
    const extensionRan = join(side, 'extension-ran');
    writeFile(side, 'bin/git-lfs', `#!/bin/sh\ntouch "${lfsRan}"\next=$(git config --get lfs.extension.probe.clean)\nif [ -n "$ext" ]; then sh -c "$ext"; fi\nexec tr a-z A-Z\n`);
    chmodSync(join(side, 'bin', 'git-lfs'), 0o755);
    const path = `${join(side, 'bin')}${delimiter}${process.env.PATH ?? ''}`;
    vi.stubEnv('PATH', path);
    const lfs = '[filter "sjlfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\trequired = true\n';
    const home = makeTempDir('sj-impact-home-');
    writeFile(home, '.gitconfig', lfs);
    vi.stubEnv('HOME', home);
    vi.stubEnv('XDG_CONFIG_HOME', join(home, 'xdg'));
    const dir = makeTempDir('sj-impact-lfs-repo-');
    initRepo(dir);
    writeFile(dir, '.gitattributes', '*.bin filter=sjlfs\n');
    writeFile(dir, 'a.bin', 'hello\n');
    plainGit(homeEnv(home, path), dir, 'add', '-A');
    plainGit(homeEnv(home, path), dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'base');
    git(dir, 'config', 'lfs.extension.probe.clean', `touch "${extensionRan}"`);
    git(dir, 'config', 'lfs.extension.probe.priority', '0');
    rmSync(lfsRan, { force: true });
    touch(join(dir, 'a.bin'));
    plainGit(homeEnv(home, path), dir, '--no-optional-locks', 'diff', '--name-status', 'HEAD');
    expect([existsSync(lfsRan), existsSync(extensionRan)]).toEqual([true, true]);
    rmSync(lfsRan);
    rmSync(extensionRan);
    touch(join(dir, 'a.bin'));

    // the stand-in's driver is not named lfs (an installed git-lfs would define that name): the touched file is a change
    expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [{ path: 'a.bin', status: 'M' }], notCompared: [] });
    expect([existsSync(lfsRan), existsSync(extensionRan)]).toEqual([false, false]);
  });

  it('lfs only: a filter named lfs in the repository config (the local scope `git lfs install --local` writes) leaves a touched file of a fresh checkout out, not changed (controls: plain git reads it clean, and with the filter off changed)', async () => {
    const { home, dir } = filteredRepo({}, true);
    touch(join(dir, 'a.bin'));
    expect(plainGit(homeEnv(home), dir, '--no-optional-locks', 'diff', '--name-status', 'HEAD')).toBe('');
    expect(plainGit(homeEnv(home), dir, '--no-optional-locks', ...filterOff('lfs'), 'diff', '--name-status', 'HEAD')).toBe('M\ta.bin\n');

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([]);
    expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [], notCompared: ['a.bin'] });
  });

  it('another filter: the same fresh checkout with a filter not named lfs is a change, so the run is wider, never narrower (controls as above)', async () => {
    const { home, dir } = filteredRepo({}, true, 'upper');
    touch(join(dir, 'a.bin'));
    expect(plainGit(homeEnv(home), dir, '--no-optional-locks', 'diff', '--name-status', 'HEAD')).toBe('');
    expect(plainGit(homeEnv(home), dir, '--no-optional-locks', ...filterOff('upper'), 'diff', '--name-status', 'HEAD')).toBe('M\ta.bin\n');

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [{ path: 'a.bin', status: 'M' }], notCompared: [] });
  });

  it('mixed: an lfs file is named as not compared, and a file of another filter and a plain edit beside it are changes', async () => {
    const { dir } = filteredRepo({ 'b.txt': 'one\n', 'c.dat': 'other\n', '.gitattributes': '*.bin filter=lfs\n*.dat filter=other\n' });
    writeFile(dir, 'b.txt', 'edited, and longer\n');
    writeFile(dir, 'c.dat', 'edited, and longer\n');
    writeFile(dir, 'a.bin', 'edited, and longer\n');

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({
      files: [
        { path: 'b.txt', status: 'M' },
        { path: 'c.dat', status: 'M' },
      ],
      notCompared: ['a.bin'],
    });
  });

  it('a real edit beside an lfs file is the one change, and the lfs file is named as not compared', async () => {
    const { dir } = filteredRepo({ 'b.txt': 'one\n' });
    writeFile(dir, 'b.txt', 'edited, and longer\n');
    touch(join(dir, 'a.bin'));

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [{ path: 'b.txt', status: 'M' }], notCompared: ['a.bin'] });
  });

  it('control: the same edits with no .gitattributes are all changes, and nothing is named as not compared', async () => {
    const dir = makeTempDir('sj-impact-filter-none-');
    initRepo(dir);
    writeFile(dir, 'a.bin', 'hello\n');
    writeFile(dir, 'b.txt', 'one\n');
    writeFile(dir, 'c.dat', 'other\n');
    commitAll(dir, 'base');
    for (const file of ['a.bin', 'b.txt', 'c.dat']) writeFile(dir, file, 'edited, and longer\n');

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({
      files: [
        { path: 'a.bin', status: 'M' },
        { path: 'b.txt', status: 'M' },
        { path: 'c.dat', status: 'M' },
      ],
      notCompared: [],
    });
  });

  it('a hostile `* filter=x` committed by the repository, with its driver in the repository config, runs nothing and hides no edit: both edits are changes (control: plain git runs the driver)', async () => {
    const dir = makeTempDir('sj-impact-filter-hostile-');
    initRepo(dir);
    writeFile(dir, '.gitattributes', '* filter=x\n');
    writeFile(dir, 'a.txt', 'one\n');
    writeFile(dir, 'b.txt', 'two\n');
    commitAll(dir, 'base');
    const { script, marker } = markerFilter();
    git(dir, 'config', 'filter.x.clean', script);
    // the same length, so only a hash tells the edit; a new time stamp makes git hash it
    writeFile(dir, 'a.txt', 'eno\n');
    writeFile(dir, 'b.txt', 'owt\n');
    touch(join(dir, 'a.txt'));
    touch(join(dir, 'b.txt'));
    execFileSync('git', ['diff', 'HEAD'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({
      files: [
        { path: 'a.txt', status: 'M' },
        { path: 'b.txt', status: 'M' },
      ],
      notCompared: [],
    });
    expect(existsSync(marker)).toBe(false);
  });

  it('a planted `* filter=lfs` with no driver still leaves a real work-tree edit out, and names it as not compared (the residual of the ruling, D346 (6))', async () => {
    const dir = makeTempDir('sj-impact-filter-planted-lfs-');
    initRepo(dir);
    writeFile(dir, '.gitattributes', '* filter=lfs\n');
    writeFile(dir, 'a.txt', 'one\n');
    commitAll(dir, 'base');
    writeFile(dir, 'a.txt', 'edited, and longer\n');

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [], notCompared: ['a.txt'] });
  });

  it('a staged change of a filtered file is compared, because the index and HEAD hold stored blobs', async () => {
    const { home, dir } = filteredRepo();
    writeFile(dir, 'a.bin', 'jello\n');
    plainGit(homeEnv(home), dir, 'add', 'a.bin');
    touch(join(dir, 'a.bin'));

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [{ path: 'a.bin', status: 'M' }], notCompared: [] });
  });

  it('a filtered file changed in the committed range stays in the change set, and is not named as not compared', async () => {
    const { home, dir } = filteredRepo();
    git(dir, 'branch', 'base');
    writeFile(dir, 'a.bin', 'jello\n');
    plainGit(homeEnv(home), dir, 'add', 'a.bin');
    plainGit(homeEnv(home), dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'next');
    touch(join(dir, 'a.bin'));

    expect(await collectChanges(dir, 'base')).toMatchObject({ files: [{ path: 'a.bin', status: 'M' }], notCompared: [] });
  });

  it('a deleted filtered file is a change: a deletion needs no filter', async () => {
    const { dir } = filteredRepo();
    rmSync(join(dir, 'a.bin'));

    expect(await collectChanges(dir, 'HEAD')).toMatchObject({ files: [{ path: 'a.bin', status: 'D' }], notCompared: [] });
  });

  it('a link the filter pattern matches, given another target, is a change: git applies no filter to a link', async () => {
    const { home, dir } = filteredRepo();
    symlinkSync('a.bin', join(dir, 'l.bin'));
    plainGit(homeEnv(home), dir, 'add', 'l.bin');
    plainGit(homeEnv(home), dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'link');
    rmSync(join(dir, 'l.bin'));
    symlinkSync('elsewhere.bin', join(dir, 'l.bin'));

    // a file written in the second of the commit may be read again by git (racily clean) and join notCompared; the link never does
    const changes = await collectChanges(dir, 'HEAD');
    expect(changes.files).toEqual([{ path: 'l.bin', status: 'M' }]);
    expect(changes.notCompared).not.toContain('l.bin');
  });

  it('a submodule the filter pattern matches, checked out at another commit and not staged, is a change: git applies no filter to it', async () => {
    const source = makeTempDir('sj-impact-sub-src-');
    initRepo(source);
    writeFile(source, 'f.txt', 'one\n');
    commitAll(source, 'sub');
    const { home, dir } = filteredRepo();
    writeFile(dir, '.gitattributes', '* filter=lfs\n');
    git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'sub.bin');
    plainGit(homeEnv(home), dir, 'add', '-A');
    plainGit(homeEnv(home), dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'add the submodule');
    writeFile(dir, 'sub.bin/g.txt', 'two\n');
    commitAll(join(dir, 'sub.bin'), 'next');

    // as in the row above, a racily clean file may join notCompared; the submodule never does
    const changes = await collectChanges(dir, 'HEAD');
    expect(changes.files).toEqual([{ path: 'sub.bin', status: 'M' }]);
    expect(changes.notCompared).not.toContain('sub.bin');
  });
});
