/** A repository can hold a pipe where a spec is expected: a command that reads the specs must end and name it, not wait. */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { respond, startServer } from '../../../test/helpers/static-server';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';

// `plan` writes specs.yaml, so it refuses one it cannot read safely before it asks the site anything (D424)
vi.mock('playwright', async (importOriginal) => {
  const actual = await importOriginal<typeof import('playwright')>();
  return { ...actual, chromium: { ...actual.chromium, launch: async () => Promise.reject(new Error('no browser in this test')) } };
});

describe.skipIf(process.platform === 'win32')('a specs.yaml that plan cannot read safely', () => {
  it.each([
    ['a pipe', (file: string) => promisify(execFile)('mkfifo', [file]), 'is not a regular file, so it was not read'],
    ['over 5 MiB', (file: string) => writeFile(file, `# ${'x'.repeat(5 * 1024 * 1024)}\n`), 'is larger than 5 MiB, so it was not read'],
  ])('plan exits 2 on %s and asks the site nothing', { timeout: 10_000 }, async (_what, make, why) => {
    const site = await startServer({ routes: { '/about': respond.html('<title>About</title>') } });
    onTestFinished(() => site.close());
    const cwd = await tempProject({ 'smokejumper.config.mjs': `export default { baseURL: '${site.url}' };\n` });
    const file = join(cwd, 'smokejumper', 'specs', 'specs.yaml');
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await make(file);
    onTestFinished(() => open(file, constants.O_WRONLY | constants.O_NONBLOCK).then((h) => h.close(), () => undefined));
    const f = fakeIo(cwd);

    const code = await runCli(['plan', '/about', '--no-model'], f.io);

    expect(code).toBe(2);
    expect(f.stderr()).toContain(`error: smokejumper/specs/specs.yaml ${why}`);
    expect(site.requests).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('a pipe in the specs folder', () => {
  it.each([
    ['run', ['run', '--no-model']],
    ['routes', ['routes']],
    ['impact', ['impact', '--base', 'HEAD']],
  ])('%s names it and exits 2 without waiting', { timeout: 5000 }, async (_name, args) => {
    const cwd = await tempProject({ 'smokejumper.config.mjs': "export default { baseURL: 'http://127.0.0.1:1' };\n" });
    const pipe = join(cwd, 'smokejumper', 'specs', 'x.md');
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await promisify(execFile)('mkfifo', [pipe]);
    // a read that waits on a pipe holds a thread until someone opens the other end
    onTestFinished(() => open(pipe, constants.O_WRONLY | constants.O_NONBLOCK).then((h) => h.close(), () => undefined));
    const f = fakeIo(cwd);

    const code = await runCli(args, f.io);

    expect(code).toBe(2);
    expect(f.stderr()).toContain('smokejumper/specs/x.md: is not a regular file, so it was not read');
  });
});
