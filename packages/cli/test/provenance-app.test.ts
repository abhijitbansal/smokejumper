// Where a run's app version comes from (D347): the owner's word, the project's package.json, then the page. Temp folders, no browser.
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { redactText } from '@smokejumper/core';
import { APP_VERSION_PATTERN, APP_VERSION_RULE, ConfigError, resolveConfig, type ResolvedConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { appVersionFromEnv, assertConfigAppVersion, resolveAppVersion } from '../src/provenance/app-version';

const ENV = 'SMOKEJUMPER_APP_VERSION';
// an AWS key id built from parts, so no committed file holds a secret-shaped string (D283)
const SECRET_SHAPED = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';

/** A config rooted in `root`, with the version the config names (if any). */
function configIn(root: string, version?: string): ResolvedConfig {
  return resolveConfig({ baseURL: 'http://localhost:3000', ...(version !== undefined ? { app: { version } } : {}) }, root, null);
}
async function projectWith(packageJson: string | null): Promise<string> {
  const root = await makeTempDir('sj-appver-');
  if (packageJson !== null) await writeFile(join(root, 'package.json'), packageJson);
  return root;
}
const pkg = (version: unknown): string => JSON.stringify({ name: 'app', version });
const PAGE = { version: '4.0.0', source: 'meta' } as const;

describe('appVersionFromEnv', () => {
  it('returns the value of SMOKEJUMPER_APP_VERSION', () => {
    expect(appVersionFromEnv({ [ENV]: '1.2.3' })).toBe('1.2.3');
  });

  it('trims the value and removes invisible characters', () => {
    expect(appVersionFromEnv({ [ENV]: ' 1.2\u200b.3 ' })).toBe('1.2.3');
  });

  it.each([[undefined], [''], ['   ']])('is undefined for %j', (value) => {
    expect(appVersionFromEnv({ [ENV]: value })).toBeUndefined();
  });

  it('throws a ConfigError with the rule, and without the value, when the value is not a version', () => {
    let error: unknown;
    try {
      appVersionFromEnv({ [ENV]: 'x y' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe(`${ENV} must be ${APP_VERSION_RULE}`);
    expect((error as Error).message).not.toContain('x y');
  });

  it('throws, without the value, when the value has the shape of a secret', () => {
    expect(APP_VERSION_PATTERN.test(SECRET_SHAPED)).toBe(true); // control: the pattern accepts it
    expect(redactText(SECRET_SHAPED)).not.toBe(SECRET_SHAPED); // control: the shape is known
    let error: unknown;
    try {
      appVersionFromEnv({ [ENV]: SECRET_SHAPED });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe(`${ENV} must not have the shape of a secret`);
    expect((error as Error).message).not.toContain(SECRET_SHAPED);
  });
});

describe('assertConfigAppVersion', () => {
  it('passes a config with no version and one with a version, which is then the app version of a run', async () => {
    const root = await projectWith(null);
    expect(() => assertConfigAppVersion(configIn(root))).not.toThrow();
    expect(() => assertConfigAppVersion(configIn(root, '1.4.2'))).not.toThrow();
    expect(await resolveAppVersion({ env: {}, config: configIn(root, '1.4.2'), baseURL: 'http://localhost:3000' })).toEqual({ version: '1.4.2', source: 'config' });
  });

  it('throws the ConfigError of the config key, without the value, for a secret-shaped version', async () => {
    const root = await projectWith(null);
    let error: unknown;
    try {
      assertConfigAppVersion(configIn(root, SECRET_SHAPED));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe('config: invalid config key "app.version": must not have the shape of a secret');
  });
});

describe('resolveAppVersion', () => {
  const LOCAL = 'http://localhost:3000';

  it.each([
    ['the environment beats the config, package.json and the page', { env: '1.0.0', config: '2.0.0', pkg: '3.0.0', page: PAGE }, { version: '1.0.0', source: 'env' }],
    ['the config beats package.json and the page', { config: '2.0.0', pkg: '3.0.0', page: PAGE }, { version: '2.0.0', source: 'config' }],
    ['package.json beats the page', { pkg: '3.0.0', page: PAGE }, { version: '3.0.0', source: 'package.json' }],
    ['the page is the last source', { page: PAGE }, { version: '4.0.0', source: 'meta' }],
    ['a page result keeps its own source', { page: { version: 'b77', source: 'next-data' } }, { version: 'b77', source: 'next-data' }],
  ] as const)('%s', async (_name, given, expected) => {
    const root = await projectWith('pkg' in given ? pkg(given.pkg) : null);
    const result = await resolveAppVersion({
      env: 'env' in given ? { [ENV]: given.env } : {},
      config: configIn(root, 'config' in given ? given.config : undefined),
      baseURL: LOCAL,
      ...('page' in given ? { page: given.page } : {}),
    });
    expect(result).toEqual(expected);
    // the report is redacted as a whole: a version redaction would change would then fail the schema
    expect(redactText(result?.version ?? '')).toBe(result?.version);
  });

  it('is null when no source has a version', async () => {
    const root = await projectWith(pkg(undefined));
    expect(await resolveAppVersion({ env: {}, config: configIn(root), baseURL: LOCAL })).toBeNull();
  });

  describe('package.json', () => {
    it.each([
      ['http://localhost:3000'],
      ['http://127.0.0.1:5173'],
      ['http://[::1]:8080'],
    ])('is read for %s', async (baseURL) => {
      const root = await projectWith(pkg('3.0.0'));
      expect(await resolveAppVersion({ env: {}, config: configIn(root), baseURL, page: PAGE })).toEqual({ version: '3.0.0', source: 'package.json' });
    });

    it('is not read for a deployed host, and the same folder gives it for a loopback URL (control)', async () => {
      const root = await projectWith(pkg('3.0.0'));
      const config = configIn(root);
      expect(await resolveAppVersion({ env: {}, config, baseURL: 'https://staging.example.com', page: PAGE })).toEqual({ version: '4.0.0', source: 'meta' });
      expect(await resolveAppVersion({ env: {}, config, baseURL: 'http://localhost:3000', page: PAGE })).toEqual({ version: '3.0.0', source: 'package.json' });
    });

    it('is not read for an anonymous crawl of a URL that is not the project\'s', async () => {
      const root = await projectWith(pkg('3.0.0'));
      const base = { env: {}, config: configIn(root), baseURL: LOCAL, page: PAGE };
      expect(await resolveAppVersion({ ...base, anonymous: true })).toEqual({ version: '4.0.0', source: 'meta' });
      expect(await resolveAppVersion(base)).toEqual({ version: '3.0.0', source: 'package.json' }); // control
    });

    it('is not read for a host that only starts with localhost', async () => {
      const root = await projectWith(pkg('3.0.0'));
      expect(await resolveAppVersion({ env: {}, config: configIn(root), baseURL: 'http://localhost.example.com', page: PAGE })).toEqual({ version: '4.0.0', source: 'meta' });
    });

    it.each([
      ['is missing', null],
      ['is not JSON', '{ not json'],
      ['is JSON that is not an object', '[1]'],
      ['is 2 MiB', JSON.stringify({ version: '3.0.0', pad: 'x'.repeat(2 * 1024 * 1024) })],
      ['has a version with a space', pkg('1.0 beta')],
      ['has a version that is not a string', pkg(3)],
      ['has a version that is markup', pkg('<img src=x onerror=1>')],
      ['has a version with the shape of a secret', pkg(SECRET_SHAPED)],
    ])('falls through to the page when it %s', async (_name, content) => {
      const root = await projectWith(content);
      expect(await resolveAppVersion({ env: {}, config: configIn(root), baseURL: LOCAL, page: PAGE })).toEqual({ version: '4.0.0', source: 'meta' });
    });

    it('is read when it is just under 1 MiB (control for the size limit)', async () => {
      const body = JSON.stringify({ version: '3.0.0', pad: 'x'.repeat(1024 * 1024 - 100) });
      expect(body.length).toBeLessThanOrEqual(1024 * 1024);
      const root = await projectWith(body);
      expect(await resolveAppVersion({ env: {}, config: configIn(root), baseURL: LOCAL, page: PAGE })).toEqual({ version: '3.0.0', source: 'package.json' });
    });

    it('is skipped when it is a folder, not a file', async () => {
      const root = await projectWith(null);
      await mkdir(join(root, 'package.json'));
      expect(await resolveAppVersion({ env: {}, config: configIn(root), baseURL: LOCAL, page: PAGE })).toEqual({ version: '4.0.0', source: 'meta' });
    });

    // Opening a pipe waits for a writer that never comes: the file must be tested before it is opened.
    it.skipIf(process.platform === 'win32')('is skipped when it is a pipe, and is not opened', async () => {
      const root = await projectWith(null);
      await promisify(execFile)('mkfifo', [join(root, 'package.json')]);
      expect(await resolveAppVersion({ env: {}, config: configIn(root), baseURL: LOCAL, page: PAGE })).toEqual({ version: '4.0.0', source: 'meta' });
    }, 10_000);

  });

  it('throws the ConfigError of the config key for a secret-shaped config version', async () => {
    const root = await projectWith(null);
    await expect(resolveAppVersion({ env: {}, config: configIn(root, SECRET_SHAPED), baseURL: LOCAL })).rejects.toThrow(
      'invalid config key "app.version": must not have the shape of a secret',
    );
  });

  it('throws for a secret-shaped value of the environment', async () => {
    const root = await projectWith(null);
    await expect(resolveAppVersion({ env: { [ENV]: SECRET_SHAPED }, config: configIn(root), baseURL: LOCAL })).rejects.toThrow(
      `${ENV} must not have the shape of a secret`,
    );
  });
});
