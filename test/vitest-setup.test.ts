import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
