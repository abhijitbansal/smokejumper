import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { checkAppVersion, cleanAppVersion, type RunApp, type RunOutcome } from '@smokejumper/core';
import { APP_VERSION_RULE, ConfigError, type ResolvedConfig } from '@smokejumper/spec';

/** The version of the app under test, as the owner gives it for one run; it wins over `app.version` of the config (D347). */
export const APP_VERSION_ENV = 'SMOKEJUMPER_APP_VERSION';

/** The most of a `package.json` that is read: a real one is a few KB, and a larger file is not the project's manifest. */
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;
/** The hosts whose `package.json` is the build of the app under test: the app runs from this folder (D347). */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The value of `SMOKEJUMPER_APP_VERSION` when set and not empty. A value that is not a version, or has the shape of a secret,
 * throws a `ConfigError` that does not echo it.
 */
export function appVersionFromEnv(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const raw = env[APP_VERSION_ENV];
  if (raw === undefined || raw.trim() === '') return undefined;
  const checked = checkAppVersion(raw);
  if ('version' in checked) return checked.version;
  throw new ConfigError(
    checked.problem === 'secret-shape' ? `${APP_VERSION_ENV} must not have the shape of a secret` : `${APP_VERSION_ENV} must be ${APP_VERSION_RULE}`,
  );
}

/**
 * Throws the `ConfigError` of the config key when `app.version` of the config has the shape of a secret: `spec` has already
 * tested the pattern, but it cannot test this, because it does not import `core`.
 */
export function assertConfigAppVersion(config: ResolvedConfig): void {
  const version = config.app.version;
  if (version !== undefined && cleanAppVersion(version) === null) {
    throw new ConfigError(`${config.file ?? 'config'}: invalid config key "app.version": must not have the shape of a secret`);
  }
}

/** The `version` of `<root>/package.json`, or undefined: a file that is missing, not a regular file, over 1 MiB, not JSON, or with no usable version. */
async function packageJsonVersion(root: string): Promise<string | undefined> {
  const file = join(root, 'package.json');
  try {
    const info = await stat(file); // before open: opening a pipe would wait for a writer
    if (!info.isFile() || info.size > MAX_PACKAGE_JSON_BYTES) return undefined;
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(MAX_PACKAGE_JSON_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_PACKAGE_JSON_BYTES) return undefined;
      const parsed: unknown = JSON.parse(buffer.toString('utf8', 0, bytesRead));
      const version = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as { version?: unknown }).version : undefined;
      return cleanAppVersion(version) ?? undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

function isLocalHost(baseURL: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(baseURL).hostname);
  } catch {
    return false;
  }
}

/**
 * The app's version and where it came from, first hit wins (D347): the environment, `config.app.version`, the `version` of
 * the project's `package.json` when `baseURL` is on this machine (a deployed site is not this folder's build), then what the
 * first page said (`page`). Null when none gave one. Every source goes through `cleanAppVersion`, the owner's too: a value
 * that a redaction would change cannot be stored, because the report is redacted whole and its schema holds the pattern.
 */
export async function resolveAppVersion(input: {
  env: Readonly<Record<string, string | undefined>>;
  config: ResolvedConfig;
  baseURL: string;
  page?: RunOutcome['appVersion'];
  /** The run is a crawl of a URL that is not the project's: the project's folder is not the build of that app, so its `package.json` is not read. */
  anonymous?: boolean;
}): Promise<RunApp | null> {
  const fromEnv = appVersionFromEnv(input.env);
  if (fromEnv !== undefined) return { version: fromEnv, source: 'env' };
  assertConfigAppVersion(input.config);
  if (input.config.app.version !== undefined) return { version: input.config.app.version, source: 'config' };
  if (input.anonymous !== true && isLocalHost(input.baseURL)) {
    const fromProject = await packageJsonVersion(input.config.root);
    if (fromProject !== undefined) return { version: fromProject, source: 'package.json' };
  }
  return input.page ? { version: input.page.version, source: input.page.source } : null;
}
