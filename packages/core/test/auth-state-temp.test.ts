// What keeps the temp file of writeStorageState safe (D279): it is never opened over something that is there, and it is
// never readable by others. The random name is pinned, so that a test can plant something at it.
import { chmod, lstat, mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { writeStorageState } from '../src/auth-state';

/** the mode of each temp file as it was right after it was written */
const written = vi.hoisted(() => [] as number[]);

vi.mock('node:crypto', async (original) => ({
  ...(await original<typeof import('node:crypto')>()),
  randomBytes: (size: number) => Buffer.alloc(size, 0xab),
}));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      await real.writeFile(...args);
      if (String(args[0]).endsWith('.tmp')) written.push((await real.stat(args[0] as string)).mode & 0o777);
    },
  };
});

const STATE = { cookies: [], origins: [] };
const PARTIAL = '.abababababababab.tmp';
const initialUmask = process.umask();

beforeEach(() => {
  written.length = 0;
});

afterEach(() => {
  process.umask(initialUmask);
});

it('writeStorageState opens no temp file that is there already, so it writes through no link', async () => {
  const root = await makeTempDir('sj-state-');
  const file = join(root, 'user.json');
  const elsewhere = join(root, 'elsewhere');
  await writeFile(elsewhere, 'untouched');
  await symlink(elsewhere, `${file}${PARTIAL}`);

  await expect(writeStorageState(file, STATE)).rejects.toThrow('EEXIST');

  expect(await readFile(elsewhere, 'utf8')).toBe('untouched');
  expect(await readdir(root)).not.toContain('user.json');
});

it.each([
  ['a link', async (path: string, target: string) => symlink(target, path)],
  ['a file', async (path: string) => writeFile(path, 'planted')],
] as const)('writeStorageState leaves %s that it did not create at the name of its temp file', async (_what, plant) => {
  const root = await makeTempDir('sj-state-');
  const file = join(root, 'user.json');
  const elsewhere = join(root, 'elsewhere');
  await writeFile(elsewhere, 'untouched');
  await plant(`${file}${PARTIAL}`, elsewhere);

  await expect(writeStorageState(file, STATE)).rejects.toThrow('EEXIST');

  // lstat: what is there is the planted entry itself, not what it points at
  await expect(lstat(`${file}${PARTIAL}`)).resolves.toBeDefined();
});

it('writeStorageState removes the temp file it made when the rename fails', async () => {
  const root = await makeTempDir('sj-state-');
  // a directory cannot be replaced by a file: the rename fails after the temp file was written
  await mkdir(join(root, 'user.json'));

  await expect(writeStorageState(join(root, 'user.json'), STATE)).rejects.toThrow();

  expect(await readdir(root)).toEqual(['user.json']);
});

it('writeStorageState gives the temp file mode 0600 from the start, whatever the umask is', async () => {
  const root = await makeTempDir('sj-state-');
  // no bit is taken away by the process: a file made with the default mode and tightened afterwards would show 0666
  process.umask(0o000);

  await writeStorageState(join(root, 'user.json'), STATE);

  expect(written).toEqual([0o600]);
});

it('writeStorageState makes the folders it creates readable by the owner only, and leaves one that is there', async () => {
  const root = await makeTempDir('sj-state-');
  process.umask(0o000);
  await chmod(root, 0o755);

  await writeStorageState(join(root, '.auth', 'deeper', 'user.json'), STATE);

  expect((await stat(join(root, '.auth'))).mode & 0o777).toBe(0o700);
  expect((await stat(join(root, '.auth', 'deeper'))).mode & 0o777).toBe(0o700);
  expect((await stat(root)).mode & 0o777).toBe(0o755);
});
