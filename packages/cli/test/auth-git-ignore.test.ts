// A saved sign-in in a git work tree that does not ignore it is said, on one line of stderr.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { Browser } from 'playwright';
import { describe, expect, it } from 'vitest';
import { GIT_GUARDS } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { isExposedToGit } from '../src/auth/git-ignore';
import { register } from '../src/commands/auth';
import { fakeChrome } from './fake-chrome';
import { fakeIo, programWith } from './fake-io';
import { configYaml } from './helpers';

const noBrowser = async (): Promise<Browser> => {
  throw new Error('no browser in a unit test');
};
const chrome = () =>
  fakeChrome({
    cookies: [{ name: 'sid', value: 'v1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
  });

/** stderr of a `from-chrome` that saved, in a project with `gitignore` (none: not a git work tree). */
async function saved(gitignore: string | undefined, stateFile = '.auth/user.json'): Promise<string> {
  const cwd = await makeTempDir('sj-auth-git-');
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1/login', auth: { user: { storageState: stateFile } } }));
  if (gitignore !== undefined) {
    execFileSync('git', ['init', '--quiet'], { cwd });
    await writeFile(join(cwd, '.gitignore'), gitignore);
  }
  const f = fakeIo(cwd, { PATH: process.env.PATH });
  const program = programWith((p, io, setCode) => register(p, io, setCode, { launch: noBrowser, connect: chrome().connect }), f.io);
  // an address with a browser id: a bare port would be asked for its address over a real socket
  expect(await program.run(['auth', 'from-chrome', 'user', '--endpoint', 'ws://127.0.0.1:1/devtools/browser/x'])).toBe(0);
  return f.stderr();
}

const warning = (file: string) =>
  `warning: git does not ignore everything that holds your session: add ${file} and ${file}.*.tmp to .gitignore\n`;

describe('a state file that git would track', () => {
  it.each([
    ['nothing is ignored', '*.log\n'],
    ['only the file is ignored, not a temporary file a killed run can leave beside it', '.auth/user.json\n'],
  ])('is warned about when %s', async (_when, gitignore) => {
    expect(await saved(gitignore)).toContain(warning('.auth/user.json'));
  });

  // "its folder" would be the whole project here
  it('is warned about by its own name when it lies in the root of the project', async () => {
    expect(await saved('*.log\n', 'user.json')).toContain(warning('user.json'));
  });

  it.each([
    ['its folder is ignored', '.auth/\n'],
    ['the lines of the warning are in .gitignore', '.auth/user.json\n.auth/user.json.*.tmp\n'],
    ['the project is no git work tree', undefined],
  ])('is not warned about when %s', async (_when, gitignore) => {
    expect(await saved(gitignore)).not.toContain('git does not ignore');
  });
});

describe('isExposedToGit', () => {
  /** A work tree that ignores nothing of its own, with a folder for the state. */
  async function workTree(): Promise<string> {
    const root = await makeTempDir('sj-auth-git-');
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    await mkdir(join(root, '.auth'));
    return root;
  }

  // a git hook sets these for its own repository
  it('asks the repository the state lies in, whatever GIT_DIR names', async () => {
    const root = await workTree();
    const other = await workTree();
    await writeFile(join(other, '.git', 'info', 'exclude'), '*\n');

    const env = { PATH: process.env.PATH, GIT_DIR: join(other, '.git') };

    expect(await isExposedToGit(join(root, '.auth', 'user.json'), { env })).toBe(true);
  });

  // the folder of a state file may be a clone of somebody else's: its config must not run anything (F4)
  it.skipIf(process.platform === 'win32')('runs no command that the config of the repository names', async () => {
    const root = await workTree();
    const marker = join(root, 'fsmonitor-ran');
    const hook = join(root, 'fsmonitor.sh');
    await writeFile(hook, `#!/bin/sh\ntouch "${marker}"\n`);
    await chmod(hook, 0o755);
    execFileSync('git', ['config', 'core.fsmonitor', hook], { cwd: root });
    // an index, which git reads, and with it asks the monitor
    await writeFile(join(root, 'tracked.txt'), 'x');
    execFileSync('git', ['add', 'tracked.txt'], { cwd: root });

    // the control: git itself does run it on this repository, so the check below can fail
    execFileSync('git', ['status', '--porcelain'], { cwd: root, env: { PATH: process.env.PATH } });
    expect(existsSync(marker)).toBe(true);
    await rm(marker);

    expect(await isExposedToGit(join(root, '.auth', 'user.json'), { env: { PATH: process.env.PATH } })).toBe(true);

    expect(existsSync(marker)).toBe(false);
  });

  // the same guards as every other git the tool starts in a folder it did not make: no monitor, hook, pager, index write or transport
  it.skipIf(process.platform === 'win32')('starts git with the guards of the run\'s own git', async () => {
    const root = await workTree();
    const bin = await makeTempDir('sj-auth-git-bin-');
    // a stand-in for git on PATH that writes down what it was given, one argument a line, one file a process
    await writeFile(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${join(bin, 'call')}.$$"\nexit 0\n`);
    await chmod(join(bin, 'git'), 0o755);
    const state = join(root, '.auth', 'user.json');

    await isExposedToGit(state, { env: { PATH: `${bin}${delimiter}${process.env.PATH}` } });

    const made = (await readdir(bin)).filter((name) => name.startsWith('call.'));
    const calls = await Promise.all(made.map(async (name) => (await readFile(join(bin, name), 'utf8')).trimEnd().split('\n')));
    const asked = (path: string): string[] => [...GIT_GUARDS, 'check-ignore', '--quiet', '--', path];
    expect(calls.sort()).toEqual([asked(state), asked(`${state}.0.tmp`)].sort());
  });

  // the folder of the state file is where git is started: a program named git in it, and a PATH entry `.`, must not make it the git that runs
  it.skipIf(process.platform === 'win32')('starts the git of PATH by its absolute path, not a program named git in the state folder', async () => {
    const root = await workTree();
    const folder = join(root, '.auth');
    const planted = join(folder, 'git');
    await writeFile(planted, '#!/bin/sh\ntouch "$(dirname "$0")/ran"\nexit 1\n');
    await chmod(planted, 0o755);
    const realDir = (process.env.PATH ?? '').split(delimiter).filter((d) => d !== '' && d !== '.').find((d) => existsSync(join(d, 'git')));
    const env = { PATH: `.${delimiter}${realDir}` };
    // control: a bare git started in the folder with this PATH is the planted one
    try {
      execFileSync('git', ['--version'], { cwd: folder, env, stdio: 'ignore' });
    } catch {
      // the planted program exits 1: what the control looks at is the file it leaves
    }
    expect(existsSync(join(folder, 'ran'))).toBe(true);
    await rm(join(folder, 'ran'));

    // the repository ignores nothing, so the real git says "not ignored" (true); the planted one would say 1 as well, and leave `ran`
    expect(await isExposedToGit(join(folder, 'user.json'), { env })).toBe(true);
    expect(existsSync(join(folder, 'ran'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('starts no git of an absolute PATH entry inside the work tree, node_modules/.bin as npx puts it in front', async () => {
    const root = await workTree();
    const bin = join(root, 'node_modules', '.bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'git'), '#!/bin/sh\ntouch "$(dirname "$0")/ran"\nexit 1\n');
    await chmod(join(bin, 'git'), 0o755);
    const realDir = (process.env.PATH ?? '').split(delimiter).filter((d) => d !== '' && d !== '.').find((d) => existsSync(join(d, 'git')));
    const env = { PATH: `${bin}${delimiter}${realDir}` };
    // control: a bare git started with this PATH is the planted one
    try {
      execFileSync('git', ['--version'], { cwd: root, env, stdio: 'ignore' });
    } catch {
      // the planted program exits 1: what the control looks at is the file it leaves
    }
    expect(existsSync(join(bin, 'ran'))).toBe(true);
    await rm(join(bin, 'ran'));

    // the repository ignores nothing, so the real git says "not ignored" (true); the planted one would say 1 as well, and leave `ran`
    expect(await isExposedToGit(join(root, '.auth', 'user.json'), { env })).toBe(true);
    expect(existsSync(join(bin, 'ran'))).toBe(false);
  });

  // a git hook sets these for its own run; they can name an ignore file of their own and so change the answer
  it.each([
    [
      'GIT_CONFIG_COUNT with its keys and values',
      (ignoresAll: string) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: ignoresAll }),
    ],
    ['GIT_CONFIG_PARAMETERS', (ignoresAll: string) => ({ GIT_CONFIG_PARAMETERS: `'core.excludesfile'='${ignoresAll}'` })],
    ['GIT_CONFIG_GLOBAL', (_ignoresAll: string, config: string) => ({ GIT_CONFIG_GLOBAL: config })],
  ])('answers for the repository, whatever %s says', async (_name, variables) => {
    const root = await workTree();
    const elsewhere = await makeTempDir('sj-auth-config-');
    const ignoresAll = join(elsewhere, 'ignore-all');
    const config = join(elsewhere, 'config');
    await writeFile(ignoresAll, '*\n');
    await writeFile(config, `[core]\n\texcludesFile = ${ignoresAll}\n`);

    const env = { PATH: process.env.PATH, ...variables(ignoresAll, config) };

    expect(await isExposedToGit(join(root, '.auth', 'user.json'), { env })).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('gives up on a git that does not answer, and finds nothing', async () => {
    const root = await workTree();
    const bin = await makeTempDir('sj-fake-git-');
    // would say "not ignored" after 5 s: only a limit of our own gives false
    await writeFile(join(bin, 'git'), `#!/bin/sh\nexec "${process.execPath}" -e 'setTimeout(() => process.exit(1), 5000)'\n`);
    await chmod(join(bin, 'git'), 0o755);

    expect(await isExposedToGit(join(root, '.auth', 'user.json'), { env: { PATH: bin }, timeoutMs: 200 })).toBe(false);
  });
});
