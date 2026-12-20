// Which git a run starts (D346 (5a)): found by an absolute lookup of PATH, never by the bare name with the project folder as the
// working directory, because a program named `git` in that folder would be run in the place of git (a Windows lookup searches the
// working directory first, and a PATH entry `.` or an empty one does the same on POSIX).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, realpath, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { findGit } from '../src/git-env';

const POSIX = process.platform !== 'win32';

async function folder(): Promise<string> {
  return realpath(await makeTempDir('sj-find-git-'));
}

/** The path of the real git, found the way a shell would. */
function realGitFile(): string {
  const found = (process.env.PATH ?? '').split(delimiter).filter((dir) => dir !== '' && dir !== '.').map((dir) => join(dir, 'git')).find((p) => existsSync(p));
  if (!found) throw new Error('no git on PATH');
  return found;
}

/** An executable named `git` in `dir` that leaves a file named `ran` beside it. */
async function plantGit(dir: string): Promise<string> {
  const file = join(dir, 'git');
  await writeFile(file, '#!/bin/sh\ntouch "$(dirname "$0")/ran"\n');
  await chmod(file, 0o755);
  return file;
}

describe.skipIf(!POSIX)('findGit on this platform', () => {
  it('finds git in the first absolute PATH entry that holds an executable file of that name', async () => {
    const [first, second, third] = [await folder(), await folder(), await folder()];
    // the first holds a folder named git and the second a file that is not executable: neither is a git
    await mkdir(join(first, 'git'));
    await writeFile(join(second, 'git'), '#!/bin/sh\n');
    await chmod(join(second, 'git'), 0o644);
    await plantGit(third);

    expect(findGit({ PATH: [first, second, third].join(delimiter) }, await folder())).toBe(join(third, 'git'));
  });

  // [name, the PATH entry that means the working directory, the folder the planted git runs from]
  it.each([
    ['a relative entry', '.', ''],
    ['an empty entry', '', ''],
    ['a relative folder name', 'bin', 'bin'],
  ])('does not look in the working directory for %s: a git planted there is not found', async (_name, entry, ranIn) => {
    const cwd = await folder();
    await plantGit(cwd);
    await mkdir(join(cwd, 'bin'));
    await plantGit(join(cwd, 'bin'));
    const real = dirname(realGitFile());
    // control: a bare `git` started in the working directory with this PATH runs the planted one
    execFileSync('git', [], { cwd, env: { PATH: `${entry}${delimiter}${real}` } });
    expect(existsSync(join(cwd, ranIn, 'ran'))).toBe(true);

    expect(findGit({ PATH: entry }, cwd)).toBeNull();
    expect(findGit({ PATH: `${entry}${delimiter}${real}` }, cwd)).toBe(join(real, 'git'));
  });

  it('skips an absolute PATH entry that is the working directory itself', async () => {
    const cwd = await folder();
    await plantGit(cwd);
    const other = await folder();
    await plantGit(other);

    expect(findGit({ PATH: `${cwd}${delimiter}${other}` }, cwd)).toBe(join(other, 'git'));
    // control: from another working directory the same first entry is found
    expect(findGit({ PATH: `${cwd}${delimiter}${other}` }, await folder())).toBe(join(cwd, 'git'));
  });

  it('is null for a PATH that holds no git, and for an empty one', async () => {
    expect(findGit({ PATH: await folder() }, await folder())).toBeNull();
    expect(findGit({ PATH: '' }, await folder())).toBeNull();
  });
});

describe('findGit rules, with a file system the test describes', () => {
  const only = (...files: string[]) => (path: string): boolean => files.includes(path);

  it('with no PATH at all searches /usr/bin and /bin, which is where a process started with no PATH finds git', () => {
    expect(findGit({}, '/work', 'linux', only('/usr/bin/git'))).toBe('/usr/bin/git');
    expect(findGit({}, '/work', 'linux', only('/bin/git'))).toBe('/bin/git');
    expect(findGit({}, '/work', 'linux', only())).toBeNull();
  });

  it('on Windows looks for git.exe and then git.com, in an absolute entry, in the PATH variable of any case, with quotes taken off', () => {
    const dirs = '"C:\\Program Files\\Git\\cmd";C:\\Windows;.;;tools';
    expect(findGit({ Path: dirs }, 'C:\\work', 'win32', only('C:\\Program Files\\Git\\cmd\\git.exe'))).toBe('C:\\Program Files\\Git\\cmd\\git.exe');
    expect(findGit({ PATH: dirs }, 'C:\\work', 'win32', only('C:\\Windows\\git.com'))).toBe('C:\\Windows\\git.com');
    // .exe wins over .com in the same folder
    expect(findGit({ PATH: 'C:\\a' }, 'C:\\work', 'win32', only('C:\\a\\git.com', 'C:\\a\\git.exe'))).toBe('C:\\a\\git.exe');
  });

  it('on Windows never takes a git.exe from the working directory, from a relative entry or from an entry that names the working directory', () => {
    // the working directory holds a git.exe, as a cloned repository can
    const present = only('C:\\work\\git.exe', 'C:\\work\\tools\\git.exe', 'C:\\real\\git.exe');
    expect(findGit({ PATH: '.;;tools;c:\\WORK\\;C:\\work' }, 'C:\\work', 'win32', present)).toBeNull();
    // control: the same PATH with an absolute entry that is not the working directory finds that one
    expect(findGit({ PATH: '.;;tools;c:\\WORK\\;C:\\real' }, 'C:\\work', 'win32', present)).toBe('C:\\real\\git.exe');
  });

  it('on Windows, git.cmd and a bare git are not git: only a program git.exe or git.com is started', () => {
    expect(findGit({ PATH: 'C:\\a' }, 'C:\\work', 'win32', only('C:\\a\\git.cmd', 'C:\\a\\git', 'C:\\a\\git.bat'))).toBeNull();
  });
});
