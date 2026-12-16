import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { STATE_FILE_MODE, writeStorageState } from '../src/auth-state';

const STATE = {
  cookies: [
    { name: 'sid', value: 'v1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' as const },
  ],
  origins: [],
};

it('writeStorageState creates the folders and writes the state as JSON with mode 0600', async () => {
  const root = await makeTempDir('sj-state-');
  const file = join(root, 'a', 'b', 'user.json');

  await writeStorageState(file, STATE);

  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(STATE);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(STATE_FILE_MODE).toBe(0o600);
  expect(await readdir(join(root, 'a', 'b'))).toEqual(['user.json']); // no temp file left
});

it('writeStorageState replaces an existing file that had a wider mode, and the new file is 0600', async () => {
  const root = await makeTempDir('sj-state-');
  const file = join(root, 'user.json');
  await writeFile(file, 'old', { mode: 0o644 });

  await writeStorageState(file, STATE);

  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(STATE);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
});

it('writeStorageState twice with the same state leaves the same bytes', async () => {
  const root = await makeTempDir('sj-state-');
  const file = join(root, 'user.json');

  await writeStorageState(file, STATE);
  const first = await readFile(file, 'utf8');
  await writeStorageState(file, STATE);

  expect(await readFile(file, 'utf8')).toBe(first);
});

it('writeStorageState that cannot move the file into place rejects, leaves what was there and no temp file', async () => {
  const root = await makeTempDir('sj-state-');
  const file = join(root, 'user.json');
  await mkdir(join(file, 'kept'), { recursive: true }); // a non-empty folder where the file belongs: rename fails

  await expect(writeStorageState(file, STATE)).rejects.toThrow();

  expect(await readdir(root)).toEqual(['user.json']);
  expect(await readdir(file)).toEqual(['kept']);
});

it('writeStorageState handles a path with a space and a non-ASCII letter', async () => {
  const root = await makeTempDir('sj-state-');
  const file = join(root, 'my états', 'user.json');

  await writeStorageState(file, STATE);

  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(STATE);
});
