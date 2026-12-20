// How @smokejumper/impact starts git (D346 (5a), (11)): the same way the rest of the product does. By the absolute path of the git on
// PATH, never a program named git in the project folder, and with no command from the repository's config. Real git in temp folders;
// POSIX only (the planted program and the monitor are shell scripts).
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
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

    await expect(getChangedFiles(dir, 'HEAD')).rejects.toMatchObject({ name: 'GitError', exitCode: null });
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
