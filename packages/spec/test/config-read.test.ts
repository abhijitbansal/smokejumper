// A config is a file of the repository, which holds what it likes. Reading it must end: a pipe is not waited on, a device or
// a large file is not read into memory, and aliases (*name) cannot make the work grow without end (D428).
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { ConfigError } from '../src/errors';
import { loadConfigFile } from '../src/config';

const BASE = 'baseURL: http://localhost:3000\n';
const LIMIT = 256 * 1024;

async function fileOf(content: string): Promise<string> {
  const file = join(await makeTempDir('sj-read-'), 'smokejumper.config.yaml');
  await writeFile(file, content);
  return file;
}

/** What loading `file` ends with: `loaded`, or the message of its `ConfigError`. */
const outcomeOf = (file: string): Promise<string> =>
  loadConfigFile(file, {}).then(
    () => 'loaded',
    (error: unknown) => (error instanceof ConfigError ? error.message : `not a ConfigError: ${String(error)}`),
  );

/** `BASE`, then a comment that brings the file to `bytes` bytes. */
const ofSize = (bytes: number): string => `${BASE}#${'x'.repeat(bytes - BASE.length - 1)}`;

describe('what is read as a config', () => {
  it.skipIf(process.platform === 'win32')('refuses a pipe without waiting for a writer', async () => {
    const file = join(await makeTempDir('sj-read-'), 'smokejumper.config.yaml');
    execFileSync('mkfifo', [file]);

    const outcome = await Promise.race([outcomeOf(file), sleep(2000).then(() => 'it waited for a writer')]);
    // releases a reader that still waits, so that the test process can end
    await open(file, constants.O_WRONLY | constants.O_NONBLOCK).then(
      (handle) => handle.close(),
      () => {},
    );

    expect(outcome).toBe(`could not load ${file}: it is not a regular file`);
  });

  it.skipIf(process.platform === 'win32')('refuses a link to a device', async () => {
    const file = join(await makeTempDir('sj-read-'), 'smokejumper.config.yaml');
    await symlink('/dev/null', file);

    expect(await outcomeOf(file)).toBe(`could not load ${file}: it is not a regular file`);
  });

  it('says that a folder is a folder', async () => {
    const file = join(await makeTempDir('sj-read-'), 'smokejumper.config.yaml');
    await mkdir(file);

    expect(await outcomeOf(file)).toBe(`could not load ${file}: it is a folder`);
  });

  it('refuses a file of more than 256 KB', async () => {
    const file = await fileOf(ofSize(LIMIT + 1));

    expect(await outcomeOf(file)).toBe(`could not load ${file}: it is larger than 256 KB`);
  });

  it('control: takes a file of 256 KB, and a link to it', async () => {
    const file = await fileOf(ofSize(LIMIT));
    const link = join(await makeTempDir('sj-read-'), 'smokejumper.config.yaml');
    await symlink(file, link);

    expect([await outcomeOf(file), await outcomeOf(link)]).toEqual(['loaded', 'loaded']);
  });
});

/** `count` globs, each written once with an anchor and used once by an alias of it. */
const aliased = (count: number): string => `${BASE}exclude:\n${Array.from({ length: count }, (_, i) => `  - &a${i} /x${i}\n  - *a${i}\n`).join('')}`;

describe('the aliases of a config', () => {
  it('refuses more than 100', async () => {
    const file = await fileOf(aliased(101));

    expect(await outcomeOf(file)).toMatch(/^.+smokejumper\.config\.yaml: line \d+, column \d+: the file has more than 100 aliases \(\*name\); write the values out$/);
  });

  it('control: takes 100', async () => {
    expect(await outcomeOf(await fileOf(aliased(100)))).toBe('loaded');
  });

  // 60 aliases of a list of 5,000 are 300,000 values, from a file of 30 KB
  it('refuses aliases that stand for more than 200,000 values', async () => {
    const list = `[${'a,'.repeat(5000)}a]`;
    const file = await fileOf(`${BASE}exclude:\n  - &big ${list}\n${'  - *big\n'.repeat(60)}`);

    expect(await outcomeOf(file)).toBe(`${file}: the aliases (*name) of the file expand to too many values; write the values out`);
  });
});
