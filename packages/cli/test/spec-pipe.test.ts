/** A repository can hold a pipe where a spec is expected: a command that reads the specs must end and name it, not wait. */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';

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
