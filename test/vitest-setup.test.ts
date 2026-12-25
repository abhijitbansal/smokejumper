import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from './helpers/tmp';

// L6: the setup file keeps every test's run log out of the real home folder, also when SMOKEJUMPER_LOG_DIR is set to the empty string
// (the CLI reads an empty value as "use the home folder", so `??=` would leave the real one in use).
const TEST_LOG_DIR = join(tmpdir(), 'smokejumper-test-logs');

describe('vitest.setup.ts SMOKEJUMPER_LOG_DIR', () => {
  const savedLogDir = process.env.SMOKEJUMPER_LOG_DIR;
  const savedFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (savedLogDir === undefined) delete process.env.SMOKEJUMPER_LOG_DIR;
    else process.env.SMOKEJUMPER_LOG_DIR = savedLogDir;
    globalThis.fetch = savedFetch;
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])('points %s at a folder of the tests, never the home folder', async (_name, value) => {
    if (value === undefined) delete process.env.SMOKEJUMPER_LOG_DIR;
    else process.env.SMOKEJUMPER_LOG_DIR = value;
    await import('../vitest.setup');
    expect(process.env.SMOKEJUMPER_LOG_DIR).toBe(TEST_LOG_DIR);
  });

  it('keeps a folder that the caller chose (positive control: the setup does not overwrite a set value)', async () => {
    const own = join(tmpdir(), 'smokejumper-own-log-dir');
    process.env.SMOKEJUMPER_LOG_DIR = own;
    await import('../vitest.setup');
    expect(process.env.SMOKEJUMPER_LOG_DIR).toBe(own);
  });
});

// `git commit` starts `git maintenance run --auto --detach`: it repacks the repository while the next git command of the test runs,
// which then failed now and then with "could not parse HEAD" (D524).
describe('vitest.setup.ts and the git repositories of the tests', () => {
  it('lets no commit start a git process that outlives it, also with the bare environment of the git helpers', async () => {
    const repo = await makeTempDir('sj-setup-git-');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TRACE: join(await makeTempDir('sj-setup-trace-'), 'trace') };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' });
    git('init', '-q');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', '-A');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'one');
    const trace = readFileSync(env.GIT_TRACE, 'utf8');
    expect(trace).toContain('built-in: git commit'); // the trace did record (positive control)
    expect(trace).not.toMatch(/maintenance run|gc --auto/);
  });
});
