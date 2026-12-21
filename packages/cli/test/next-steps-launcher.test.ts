import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { launcherPrefix, prefixFor } from '../src/next-steps/launcher';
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
