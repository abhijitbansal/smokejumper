// A saved sign-in in a git work tree that does not ignore it is said, on one line of stderr.
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { register } from '../src/commands/auth';
import { fakeChrome } from './fake-chrome';
import { fakeIo, programWith } from './fake-io';

const noBrowser = async (): Promise<Browser> => {
  throw new Error('no browser in a unit test');
};
const chrome = () =>
  fakeChrome({
    cookies: [{ name: 'sid', value: 'v1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
  });

/** stderr of a `from-chrome` that saved, in a project with `gitignore` (none: not a git work tree). */
async function saved(gitignore: string | undefined): Promise<string> {
  const cwd = await makeTempDir('sj-auth-git-');
  await writeFile(
    join(cwd, 'smokejumper.config.mjs'),
    "export default { baseURL: 'http://127.0.0.1:1/login', auth: { user: { storageState: '.auth/user.json' } } };\n",
  );
  if (gitignore !== undefined) {
    execFileSync('git', ['init', '--quiet'], { cwd });
    await writeFile(join(cwd, '.gitignore'), gitignore);
  }
  const f = fakeIo(cwd);
  const program = programWith((p, io, setCode) => register(p, io, setCode, { launch: noBrowser, connect: chrome().connect }), f.io);
  // an address with a browser id: a bare port would be asked for its address over a real socket
  expect(await program.run(['auth', 'from-chrome', 'user', '--endpoint', 'ws://127.0.0.1:1/devtools/browser/x'])).toBe(0);
  return f.stderr();
}

const WARNING = 'warning: git does not ignore everything that holds your session: add the folder of .auth/user.json to .gitignore\n';

describe('a state file that git would track', () => {
  it.each([
    ['nothing is ignored', '*.log\n'],
    ['only the file is ignored, not a temporary file a killed run can leave beside it', '.auth/user.json\n'],
  ])('is warned about when %s', async (_when, gitignore) => {
    expect(await saved(gitignore)).toContain(WARNING);
  });

  it.each([
    ['its folder is ignored', '.auth/\n'],
    ['the project is no git work tree', undefined],
  ])('is not warned about when %s', async (_when, gitignore) => {
    expect(await saved(gitignore)).not.toContain('git does not ignore');
  });
});
