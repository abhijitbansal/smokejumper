/**
 * `init` runs in a folder someone else may have made: it refuses a link, or a pipe it would wait on, where it reads or writes,
 * before it writes anything.
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { runInit, type InitOptions } from '../src/commands/init';
import { fakeIo } from './fake-io';

const dirs: string[] = [];
const pipes: string[] = [];
afterEach(async () => {
  // a read that waits on a pipe holds a thread until someone opens the other end
  await Promise.all(pipes.splice(0).map(async (p) => open(p, constants.O_WRONLY | constants.O_NONBLOCK).then((h) => h.close(), () => undefined)));
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sj-init-links-'));
  dirs.push(dir);
  return dir;
}

async function init(cwd: string, options: InitOptions = {}) {
  const f = fakeIo(cwd);
  const code = await runInit(options, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const refused = (rel: string, why: string): string => `error: init does not use ${rel}: it ${why}, and init reads and writes real files only. Nothing was written.\n`;

/** A folder outside the project that a link leads to, with one file in it. */
async function outside(name: string, content: string): Promise<{ dir: string; file: string }> {
  const dir = await folder();
  const file = join(dir, name);
  await writeFile(file, content);
  return { dir, file };
}

describe('init and a link where it reads or writes', () => {
  it.each(['.gitignore', 'package.json'])('refuses a linked %s before it writes anything, and leaves the target as it was', async (rel) => {
    const target = await outside(rel, rel === 'package.json' ? '{}\n' : 'mine\n');
    const before = await readFile(target.file, 'utf8');
    const dir = await folder();
    await symlink(target.file, join(dir, rel));

    const r = await init(dir);

    expect(r).toEqual({ code: 2, stdout: '', stderr: refused(rel, 'is a link') });
    expect(await readdir(dir)).toEqual([rel]);
    expect(await readFile(target.file, 'utf8')).toBe(before);
  });

  it.each(['smokejumper', 'smokejumper/specs'])('refuses a linked %s folder, and writes nothing into it', async (rel) => {
    const elsewhere = await folder();
    const dir = await folder();
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await symlink(elsewhere, join(dir, rel));

    const r = await init(dir);

    expect(r).toEqual({ code: 2, stdout: '', stderr: refused(rel, 'is a link') });
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it.each(['smokejumper/specs/specs.yaml', 'smokejumper/auth.setup.mts'])('refuses a link to nothing at %s, before it writes the config', async (rel) => {
    const elsewhere = await folder();
    const dir = await folder();
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await symlink(join(elsewhere, 'made'), join(dir, rel));

    const r = await init(dir);

    expect(r).toEqual({ code: 2, stdout: '', stderr: refused(rel, 'is a link') });
    expect(await readdir(dir)).toEqual(['smokejumper']);
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it('takes a link to nothing at smokejumper.config.yaml for a config that is there, and writes nothing through it', async () => {
    const elsewhere = await folder();
    const dir = await folder();
    await symlink(join(elsewhere, 'made'), join(dir, 'smokejumper.config.yaml'));

    const r = await init(dir);

    expect(r.stdout.split('\n')[0]).toBe('skipped smokejumper.config.yaml (already exists)');
    expect(await readdir(elsewhere)).toEqual([]);
  });

  // a folder of a config name is no config (no command reads it), so `init` may not say that one is there
  it('refuses a folder at smokejumper.config.yaml, and says so', async () => {
    const dir = await folder();
    await mkdir(join(dir, 'smokejumper.config.yaml'));

    const r = await init(dir);

    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: smokejumper.config.yaml is a folder, so init cannot write the config there: move or remove it. Nothing was written.\n' });
    expect(await readdir(dir)).toEqual(['smokejumper.config.yaml']);
  });

  it('takes the .yml beside a folder named .yaml for the config', async () => {
    const dir = await folder();
    await mkdir(join(dir, 'smokejumper.config.yaml'));
    await writeFile(join(dir, 'smokejumper.config.yml'), 'baseURL: http://127.0.0.1:1\n');

    const r = await init(dir);

    expect([r.code, r.stdout.split('\n')[0]]).toEqual([0, 'skipped smokejumper.config.yaml (smokejumper.config.yml exists)']);
  });

  it('says nothing of an old config about a folder named like one', async () => {
    const dir = await folder();
    await mkdir(join(dir, 'smokejumper.config.ts'));

    const r = await init(dir);

    expect([r.code, r.stderr]).toEqual([0, '']);
  });

  it('--print-config refuses a linked package.json and prints no config', async () => {
    const target = await outside('package.json', '{"type":"module"}\n');
    const dir = await folder();
    await symlink(target.file, join(dir, 'package.json'));

    const r = await init(dir, { printConfig: true });

    expect(r).toEqual({ code: 2, stdout: '', stderr: refused('package.json', 'is a link') });
  });
});

describe.skipIf(process.platform === 'win32')('init and a pipe where it reads', () => {
  it.each(['package.json', '.gitignore'])('refuses a pipe at %s at once, and writes nothing', { timeout: 5000 }, async (rel) => {
    const dir = await folder();
    await promisify(execFile)('mkfifo', [join(dir, rel)]);
    pipes.push(join(dir, rel));

    const r = await init(dir);

    expect(r).toEqual({ code: 2, stdout: '', stderr: refused(rel, 'is not a regular file') });
    expect(await readdir(dir)).toEqual([rel]);
  });
});
