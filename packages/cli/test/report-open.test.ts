import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runReport } from '../src/commands/report';
import type { Io } from '../src/io';
import { makeTempDir } from '../../../test/helpers/tmp';

async function setup() {
  const cwd = await makeTempDir('sj-open-');
  const dir = join(cwd, '.smokejumper', 'runs', '20261203-100000-abcd');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'report.html'), '<html></html>');
  await writeFile(join(cwd, '.smokejumper', 'runs', 'latest.txt'), '20261203-100000-abcd\n');
  return { cwd, file: join(dir, 'report.html') };
}

function fakeIo(cwd: string, over: Partial<Io> & { opened?: string[] } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const opened = over.opened ?? [];
  const io: Io = {
    cwd,
    env: {},
    stdoutIsTTY: true,
    platform: 'darwin',
    out: (t) => void out.push(t),
    err: (t) => void err.push(t),
    open: async (target) => void opened.push(target),
    ...over,
  };
  return { io, out, err, opened };
}

describe('runReport opening behaviour', () => {
  it('opens the report on a terminal when neither --print nor CI is set', async () => {
    const { cwd, file } = await setup();
    const { io, out, opened } = fakeIo(cwd);
    expect(await runReport(undefined, {}, io)).toBe(0);
    expect(opened).toEqual([file]);
    expect(out).toEqual([]);
  });

  it.each([
    ['--print', { print: true }, {}, true],
    ['CI set', {}, { CI: '1' }, true],
    ['stdout piped', {}, {}, false],
  ])('prints and does not open when %s', async (_name, options, env, tty) => {
    const { cwd, file } = await setup();
    const { io, out, opened } = fakeIo(cwd, { env, stdoutIsTTY: tty });
    expect(await runReport('latest', options, io)).toBe(0);
    expect(opened).toEqual([]);
    expect(out.join('')).toBe(`${file}\n`);
  });

  it('prints the path when the platform has no opener', async () => {
    const { cwd, file } = await setup();
    const { io, out, opened } = fakeIo(cwd, { platform: 'win32' });
    expect(await runReport(undefined, {}, io)).toBe(0);
    expect(opened).toEqual([]);
    expect(out.join('')).toBe(`${file}\n`);
  });
});
