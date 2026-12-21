// What every git the product starts is given (D346 (4), (5a), (6)): a PATH in which no entry names the project folder, so a program
// that git or its shell looks up by a bare name (a filter command such as `git-lfs clean -- %f` or `tr`) is never one the folder
// holds; the names of every filter driver any config defines; and which modified paths a filter attribute covers.
import { mkdir, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { filterNamesOf, findGit, gitEnvFor, lfsPathsOf } from '../src/git-env';

const POSIX = process.platform !== 'win32';

async function folder(): Promise<string> {
  return realpath(await makeTempDir('sj-git-env-'));
}

describe.skipIf(!POSIX)('gitEnvFor gives git a PATH with no entry in the project folder', () => {
  it('drops an empty entry, `.`, a relative entry, the folder itself and an entry inside it, and keeps the rest in order', async () => {
    const project = await folder();
    const outside = await folder();
    const path = ['', '.', 'bin', project, join(project, 'node_modules', '.bin'), outside, '/usr/bin', ''].join(':');

    expect(gitEnvFor({ PATH: path }, project).PATH).toBe(`${outside}:/usr/bin`);
  });

  it('drops an entry outside the folder by name that is a link into it', async () => {
    const project = await folder();
    await mkdir(join(project, 'tools'));
    const links = await folder();
    await symlink(join(project, 'tools'), join(links, 'tools'));

    expect(gitEnvFor({ PATH: `${join(links, 'tools')}:/usr/bin` }, project).PATH).toBe('/usr/bin');
  });

  it('drops an entry inside the work tree that holds the folder: the node_modules/.bin of a monorepo root, from a package', async () => {
    const root = await folder();
    await mkdir(join(root, '.git'));
    await mkdir(join(root, 'packages', 'app'), { recursive: true });
    const outside = await folder();

    expect(gitEnvFor({ PATH: `${join(root, 'node_modules', '.bin')}:${outside}` }, join(root, 'packages', 'app')).PATH).toBe(outside);
    // control: with no `.git` above it the package folder is the project, and the root's entry is outside it
    const plain = await folder();
    await mkdir(join(plain, 'packages', 'app'), { recursive: true });
    expect(gitEnvFor({ PATH: `${join(plain, 'node_modules', '.bin')}:${outside}` }, join(plain, 'packages', 'app')).PATH).toBe(`${join(plain, 'node_modules', '.bin')}:${outside}`);
  });

  it('keeps an entry beside the folder whose name starts with the folder name', async () => {
    const project = await folder();
    const sibling = `${project}-tools`;
    await mkdir(sibling);

    expect(gitEnvFor({ PATH: `${sibling}:/usr/bin` }, project).PATH).toBe(`${sibling}:/usr/bin`);
  });

  it('leaves an empty PATH when no entry is kept, and findGit then finds no git to start', async () => {
    const project = await folder();
    const env = gitEnvFor({ PATH: `.:bin:${project}` }, project);

    expect(env.PATH).toBe('');
    expect(findGit(env, project)).toBeNull();
  });

  it('leaves PATH unset when the caller sets none', async () => {
    expect('PATH' in gitEnvFor({ HOME: '/home/example' }, await folder())).toBe(false);
  });
});

describe('gitEnvFor on Windows', () => {
  it('reads the PATH variable of any case, drops relative entries and entries in the folder in any case, quoted or not, and keeps the rest', () => {
    const path = ['.', '', 'tools', '"C:\\Work\\node_modules\\.bin"', 'c:\\WORK', 'C:\\work\\bin', 'C:\\Program Files\\Git\\cmd', 'C:\\workshop'].join(';');

    expect(gitEnvFor({ Path: path }, 'C:\\work', 'win32').Path).toBe('C:\\Program Files\\Git\\cmd;C:\\workshop');
  });
});

describe('filterNamesOf', () => {
  it('names every filter driver of the answer, from any config, each once', () => {
    const answer = 'filter.lfs.clean\0filter.lfs.smudge\0filter.lfs.process\0filter.lfs.required\0filter.a"b\\c.clean\0filter.x.y.smudge\0';

    expect(filterNamesOf(answer)).toEqual(['lfs', 'a"b\\c', 'x.y']);
  });

  it('names nothing in an empty answer', () => {
    expect(filterNamesOf('')).toEqual([]);
  });
});

describe('lfsPathsOf', () => {
  // the owner's ruling of 2026-12-20 (D346 (6)): only a file whose filter is named `lfs` is left out; any other filter is compared raw
  it('lists the paths whose filter attribute is exactly lfs, and no path of another filter, of no filter or of a look-alike name', () => {
    const answer = [
      ['a.bin', 'filter', 'lfs'],
      ['b.txt', 'filter', 'unspecified'],
      ['c.txt', 'filter', 'unset'],
      ['d.txt', 'filter', 'set'],
      ['name with\nnewline.bin', 'filter', 'lfs'],
      ['sub/e.psd', 'filter', 'a"b\\c'],
      ['f.bin', 'filter', 'LFS'],
      ['g.bin', 'filter', 'lfs2'],
      ['h.bin', 'filter', ''],
      ['i.bin', 'filter', 'x'],
    ]
      .map((triple) => `${triple.join('\0')}\0`)
      .join('');

    expect(lfsPathsOf(answer)).toEqual(['a.bin', 'name with\nnewline.bin']);
  });

  it('lists nothing in an empty answer', () => {
    expect(lfsPathsOf('')).toEqual([]);
  });

  // the never-rule of the ruling: a path whose filter is not exactly lfs is never left out, whatever the value or the path holds
  const noNul = (s: string): string => s.replaceAll('\0', '');
  const entry = fc.record({
    path: fc.string({ maxLength: 12 }).map(noNul),
    lfs: fc.boolean(),
    other: fc.string({ maxLength: 12 }).map(noNul).map((v) => (v === 'lfs' ? 'lfs ' : v)),
  });
  test.prop([fc.array(entry, { maxLength: 8 })], { numRuns: 300 })('lists exactly the paths marked lfs, in order, and never one of another value', (entries) => {
    const answer = entries.map((e) => `${e.path}\0filter\0${e.lfs ? 'lfs' : e.other}\0`).join('');

    expect(lfsPathsOf(answer)).toEqual(entries.filter((e) => e.lfs).map((e) => e.path));
  });
});
