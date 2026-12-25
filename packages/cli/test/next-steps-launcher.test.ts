import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launcherPrefix, prefixFor, startedAs } from '../src/next-steps/launcher';
import { makeTempDir } from '../../../test/helpers/tmp';

const NPX = 'npx smokejumper';

describe('prefixFor', () => {
  it('says npx when a package manager started the tool (npm exec, pnpm exec, yarn, bun all set the user agent)', () => {
    expect(prefixFor({ userAgent: 'npm/11.5.1 node/v24.7.0 darwin arm64 workspaces/false', typedAsIs: true })).toBe(NPX);
    expect(prefixFor({ userAgent: 'pnpm/12.23.0 npm/? node/? darwin arm64', typedAsIs: true })).toBe(NPX);
  });

  it('says smokejumper when no package manager started it and the first smokejumper on the path is this very program', () => {
    expect(prefixFor({ userAgent: undefined, typedAsIs: true })).toBe('smokejumper');
    expect(prefixFor({ userAgent: '', typedAsIs: true })).toBe('smokejumper');
  });

  it('says npx when it cannot tell: no path match, so a bare smokejumper may not run', () => {
    expect(prefixFor({ userAgent: undefined, typedAsIs: false })).toBe(NPX);
  });
});

describe('launcherPrefix', () => {
  it('is npx when the io has no entry file (a hand-built io, or a run from source)', async () => {
    expect(await launcherPrefix({ env: { PATH: '/usr/bin' } })).toBe(NPX);
  });

  it('is smokejumper when a smokejumper on the path links to the running file and no package manager started it', async () => {
    const dir = await makeTempDir('sj-launch-');
    await mkdir(join(dir, 'lib'), { recursive: true });
    await mkdir(join(dir, 'bin'), { recursive: true });
    const entry = join(dir, 'lib', 'cli.js');
    await writeFile(entry, '// cli');
    await symlink(entry, join(dir, 'bin', 'smokejumper'));
    expect(await launcherPrefix({ env: { PATH: `/nowhere:${join(dir, 'bin')}` }, entryFile: entry })).toBe('smokejumper');
  });

  it('is npx for the same layout when the user agent is set (npx and pnpm exec run it from a cache or the project)', async () => {
    const dir = await makeTempDir('sj-launch-');
    await mkdir(join(dir, 'bin'), { recursive: true });
    const entry = join(dir, 'cli.js');
    await writeFile(entry, '// cli');
    await symlink(entry, join(dir, 'bin', 'smokejumper'));
    expect(await launcherPrefix({ env: { PATH: join(dir, 'bin'), npm_config_user_agent: 'npm/11.5.1 node/v24.7.0' }, entryFile: entry })).toBe(NPX);
  });

  it('is npx when the smokejumper on the path is another install than the running one', async () => {
    const dir = await makeTempDir('sj-launch-');
    await mkdir(join(dir, 'bin'), { recursive: true });
    const other = join(dir, 'other.js');
    const entry = join(dir, 'cli.js');
    await writeFile(other, '// other');
    await writeFile(entry, '// cli');
    await symlink(other, join(dir, 'bin', 'smokejumper'));
    expect(await launcherPrefix({ env: { PATH: join(dir, 'bin') }, entryFile: entry })).toBe(NPX);
  });

  it('is npx when nothing named smokejumper is on the path, or the path is not set', async () => {
    const dir = await makeTempDir('sj-launch-');
    const entry = join(dir, 'cli.js');
    await writeFile(entry, '// cli');
    expect(await launcherPrefix({ env: { PATH: join(dir, 'empty') }, entryFile: entry })).toBe(NPX);
    expect(await launcherPrefix({ env: {}, entryFile: entry })).toBe(NPX);
  });
});

describe('the prefix of a tool installed in the project', () => {
  const NPM = 'npm/11.5.1 npx/11.5.1 node/v24.7.0';
  /** A project folder with the file at `entry` in it; the run starts in `from`. */
  async function installed(entry: string, from = '.', userAgent: string | undefined = NPM): Promise<string> {
    const root = await makeTempDir('sj-launch-');
    await mkdir(join(root, dirname(entry)), { recursive: true });
    await mkdir(join(root, from), { recursive: true });
    await writeFile(join(root, entry), '// cli');
    return launcherPrefix({ env: userAgent === undefined ? { PATH: '/nowhere' } : { npm_config_user_agent: userAgent }, entryFile: join(root, entry), cwd: join(root, from) });
  }

  it.each([
    ['npm installed it', 'node_modules/smokejumper/dist/cli.js', '.', NPM],
    ['pnpm installed it', 'node_modules/.pnpm/smokejumper@0.5.0/node_modules/smokejumper/dist/cli.js', '.', NPM],
    ['the run starts in a folder of the project', 'node_modules/smokejumper/dist/cli.js', 'packages/web', NPM],
    ['node runs the installed file', 'node_modules/smokejumper/dist/cli.js', '.', undefined],
  ])('is npx --no-install, which never downloads, when %s', async (_what, entry, from, userAgent) => {
    expect(await installed(entry, from, userAgent)).toBe('npx --no-install smokejumper');
  });

  it.each([
    ['the npx cache holds the file', 'cache/_npx/1a2b/node_modules/smokejumper/dist/cli.js', '.'],
    ['a global install holds it', 'lib/node_modules/smokejumper/dist/cli.js', 'work'],
    ['the file is a checkout of the tool', 'packages/cli/dist/cli.js', '.'],
  ])('stays npx smokejumper when %s', async (_what, entry, from) => {
    expect(await installed(entry, from)).toBe(NPX);
  });
});

describe('startedAs, the first words of a command that a pack prints', () => {
  const file = async (...at: string[]): Promise<{ dir: string; entry: string }> => {
    const dir = await makeTempDir('sj-launch-');
    const entry = join(dir, ...at);
    await mkdir(dirname(entry), { recursive: true });
    await writeFile(entry, '// cli');
    return { dir, entry };
  };

  it('is node with the running file, when it was started so', async () => {
    const { dir, entry } = await file("it's mine", 'cli.js');
    expect(await startedAs({ env: { PATH: '/nowhere' }, cwd: dir, entryFile: entry, platform: 'darwin' })).toBe(`node '${entry.replace("'", "'\\''")}'`);
  });

  it('is npx without a download for the install of the project', async () => {
    const { dir, entry } = await file('node_modules', 'smokejumper', 'cli.js');
    expect(await startedAs({ env: { PATH: '/nowhere' }, cwd: dir, entryFile: entry, platform: 'darwin' })).toBe('npx --no-install smokejumper');
  });

  it.each([
    ['a package manager started it from its own cache', { npm_config_user_agent: 'npm/11.5.1' }, 'darwin', 'npx smokejumper'],
    ['the quoting of the shell is not known', {}, 'win32', 'npx smokejumper'],
  ] as const)('is npx when %s', async (_name, env, platform, expected) => {
    const { dir, entry } = await file('cache', 'cli.js');
    expect(await startedAs({ env, cwd: dir, entryFile: entry, platform })).toBe(expected);
  });

  it('is the bare name when nobody can say how it was started', async () => {
    expect(await startedAs({ env: {}, cwd: '/' })).toBe('smokejumper');
  });
});
