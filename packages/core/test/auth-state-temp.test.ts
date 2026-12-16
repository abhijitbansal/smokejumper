// What keeps the temp file of writeStorageState safe (D279): it is never opened over something that is there, and it is
// never readable by others. The random name is pinned, so that a test can plant something at it.
import { readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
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

beforeEach(() => {
  written.length = 0;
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

it('writeStorageState gives the temp file mode 0600 from the start, not only once it is in place', async () => {
  const root = await makeTempDir('sj-state-');

  await writeStorageState(join(root, 'user.json'), STATE);

  expect(written).toEqual([0o600]);
});
