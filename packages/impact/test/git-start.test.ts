// How @smokejumper/impact starts git (D346 (5a), (11)): the same way the rest of the product does. By the absolute path of the git on
// PATH, never a program named git in the project folder, and with no command from the repository's config. Real git in temp folders;
// POSIX only (the planted program and the monitor are shell scripts).
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getChangedFiles } from '../src/git';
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

  it('a filter of the repository is not run by the changed-file list (control: a plain `git diff HEAD` hashes the edited file through it)', async () => {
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

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([{ path: 'a.txt', status: 'M' }]);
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
   * run it), and `f.txt` of the submodule is then edited to another size, so git must hash it again.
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
    writeFile(dir, 'sub/f.txt', 'edited, and longer\n');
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

describe.skipIf(!POSIX)('a filter that the user installed in the global config', () => {
  // `tr` stands for git-lfs: the clean filter turns the file into what the repository stores, so an unedited file whose time stamp
  // changed hashes to the stored blob only through the filter. Switched off, git hashes the raw file and reports a change.
  const UPPER = '[filter "upper"]\n\tclean = tr a-z A-Z\n\tsmudge = tr A-Z a-z\n';
  const FILTER_OFF = ['clean', 'smudge', 'process'].flatMap((key) => ['-c', `filter.upper.${key}=`]);
  let stamp = 0;

  /** A new time stamp on a file, with the content unchanged. */
  function touch(file: string): void {
    stamp += 1;
    const time = new Date(1_900_000_000_000 + stamp * 60_000);
    utimesSync(file, time, time);
  }

  /** A git that reads the global config of `home`, and nothing else the developer has. */
  function gitIn(home: string, cwd: string, ...args: string[]): string {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, 'xdg'), GIT_TERMINAL_PROMPT: '0' };
    delete env.GIT_CONFIG_GLOBAL;
    return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  }

  /** A repository committed under that global config: `a.bin` goes through the filter; `extra` is what else is written before the commit. */
  function filteredRepo(extra: Record<string, string> = {}, attributes = '*.bin filter=upper\n'): { home: string; dir: string } {
    const home = makeTempDir('sj-impact-home-');
    writeFile(home, '.gitconfig', UPPER);
    vi.stubEnv('HOME', home);
    vi.stubEnv('XDG_CONFIG_HOME', join(home, 'xdg'));
    const dir = makeTempDir('sj-impact-global-');
    initRepo(dir);
    writeFile(dir, '.gitattributes', attributes);
    writeFile(dir, 'a.bin', 'hello\n');
    for (const [rel, content] of Object.entries(extra)) writeFile(dir, rel, content);
    gitIn(home, dir, 'add', '-A');
    gitIn(home, dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'base');
    return { home, dir };
  }

  it('stays on: a file whose time stamp changed and whose content did not is no change (controls: plain git agrees, and git with the filter off reports it)', async () => {
    const { home, dir } = filteredRepo();
    touch(join(dir, 'a.bin'));
    expect(gitIn(home, dir, '--no-optional-locks', 'diff', '--name-status', 'HEAD')).toBe('');
    expect(gitIn(home, dir, '--no-optional-locks', ...FILTER_OFF, 'diff', '--name-status', 'HEAD')).toBe('M\ta.bin\n');

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([]);
  });

  it('stays on while a filter of the repository itself is switched off: only the edit counts, and the local filter is not run (control: a plain `git diff HEAD` runs it)', async () => {
    const { home, dir } = filteredRepo({ 'b.txt': 'one\n' }, '*.bin filter=upper\n*.txt filter=evil\n');
    const { script, marker } = markerFilter();
    gitIn(home, dir, 'config', 'filter.evil.clean', script);
    writeFile(dir, 'b.txt', 'edited, and longer\n');
    touch(join(dir, 'a.bin'));
    gitIn(home, dir, '--no-optional-locks', 'diff', 'HEAD');
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([{ path: 'b.txt', status: 'M' }]);
    expect(existsSync(marker)).toBe(false);
  });

  it('is switched off when the repository sets another key of the same filter: its config can name a command for it', async () => {
    const { home, dir } = filteredRepo();
    const { script, marker } = markerFilter();
    gitIn(home, dir, 'config', 'filter.upper.clean', script);
    writeFile(dir, 'a.bin', 'edited, and longer\n');
    gitIn(home, dir, '--no-optional-locks', 'diff', 'HEAD');
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    expect(await getChangedFiles(dir, 'HEAD')).toEqual([{ path: 'a.bin', status: 'M' }]);
    expect(existsSync(marker)).toBe(false);
  });
});
