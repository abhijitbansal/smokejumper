// The one reader of a file of a run folder that is sent on (S11): opened without following a link, checked on the open handle, and
// never read past the size it was checked at.
import { appendFile, mkdir, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openRunFile, readOpened, readRunBytes, RunFileChanged, streamOpened } from '../src/commands/run-files';
import { tempProject } from './helpers';

async function folder(): Promise<string> {
  const dir = await tempProject();
  await mkdir(join(dir, 'requests'));
  await writeFile(join(dir, 'requests/a.json'), '[1,2,3]');
  return dir;
}

describe('openRunFile', () => {
  it('reads the bytes of a plain file of the run', async () => {
    expect((await readRunBytes(await folder(), 'requests/a.json')).toString()).toBe('[1,2,3]');
  });

  it('refuses a file that grows after it was checked, in a read of the whole file', async () => {
    const dir = await folder();
    const file = await openRunFile(dir, 'requests/a.json');
    await appendFile(join(dir, 'requests/a.json'), '0123456789');
    await expect(readOpened(file)).rejects.toBeInstanceOf(RunFileChanged);
    await file.handle.close();
  });

  it('refuses a file that grows after it was checked, in a stream', async () => {
    const dir = await folder();
    const file = await openRunFile(dir, 'requests/a.json');
    await appendFile(join(dir, 'requests/a.json'), '0123456789');
    await expect(async () => {
      for await (const chunk of streamOpened(file)) void chunk;
    }).rejects.toBeInstanceOf(RunFileChanged);
  });

  it('streams the checked bytes of a file that stays as it was, and closes it', async () => {
    const dir = await folder();
    const file = await openRunFile(dir, 'requests/a.json');
    const chunks: Buffer[] = [];
    for await (const chunk of streamOpened(file)) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('[1,2,3]');
    await expect(file.handle.stat()).rejects.toThrow();
  });

  it('gives the bytes that are there when a file got shorter, not more', async () => {
    const dir = await folder();
    const file = await openRunFile(dir, 'requests/a.json');
    await truncate(join(dir, 'requests/a.json'), 3);
    expect((await readOpened(file)).toString()).toBe('[1,');
    await file.handle.close();
  });

  it('refuses a symbolic link at the file, and one on the way', async () => {
    const dir = await folder();
    await symlink(join(dir, 'requests/a.json'), join(dir, 'requests/b.json'));
    await expect(readRunBytes(dir, 'requests/b.json')).rejects.toThrow('symbolic link');
    const other = await tempProject();
    await mkdir(join(other, 'real'));
    await writeFile(join(other, 'real/c.json'), '[]');
    await symlink(join(other, 'real'), join(dir, 'linked'));
    await expect(readRunBytes(dir, 'linked/c.json')).rejects.toThrow();
  });
});
