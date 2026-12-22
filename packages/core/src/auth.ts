import { existsSync } from 'node:fs';
import { chmod } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import { ConfigError, sayingWhy, shownName, type ResolvedConfig } from '@smokejumper/spec';
import { STATE_FILE_MODE, writeStorageState } from './auth-state';
import { httpContextOptions, sendAccessTo } from './http-access';
import type { AuthStates } from './types';

type SetupFn = (input: { page: Page; context: BrowserContext; baseURL: string }) => Promise<void>;

type AuthConfig = Pick<ResolvedConfig, 'auth' | 'root'> & Partial<Pick<ResolvedConfig, 'http'>>;
type AuthOptions = { browser: Browser; baseURL: string };

function entryFor(config: AuthConfig, name: string): { storageState: string; setup?: string } {
  // own keys only: every object answers to `constructor` and `__proto__`
  const entry = Object.hasOwn(config.auth, name) ? config.auth[name] : undefined;
  if (!entry) {
    const accepted = Object.keys(config.auth).map(shownName).join(', ') || '(none configured)';
    throw new ConfigError(sayingWhy(`unknown auth state "${name}"; accepted names (config.auth keys): ${accepted}`));
  }
  return entry;
}

/** The setup script's absolute path; a script that does not exist is a config error (exit 2). */
function setupPathFor(config: AuthConfig, name: string, setup: string): string {
  const setupPath = resolve(config.root, setup);
  if (!existsSync(setupPath)) throw new ConfigError(`auth state "${name}": setup script ${setup} not found`);
  return setupPath;
}

/** Runs the setup script in a fresh context and writes its storage state to `statePath`. */
async function runSetup(config: AuthConfig, opts: AuthOptions, name: string, setup: string, statePath: string): Promise<void> {
  const setupPath = setupPathFor(config, name, setup);
  const mod = (await import(pathToFileURL(setupPath).href)) as { default?: SetupFn };
  if (typeof mod.default !== 'function') {
    throw new ConfigError(`auth setup ${setup} must export a default async function ({ page, context, baseURL })`);
  }
  // sign-in happens behind the same protection as the pages (D154)
  const origin = new URL(opts.baseURL).origin;
  const context = await opts.browser.newContext({ baseURL: opts.baseURL, ...httpContextOptions(config.http) });
  try {
    await sendAccessTo(context, config.http, origin);
    const page = await context.newPage();
    await mod.default({ page, context, baseURL: opts.baseURL });
    await writeStorageState(statePath, await context.storageState());
  } finally {
    await context.close();
  }
}

/** A state file written before D141, or by hand, keeps whatever mode it had: tighten it. A read-only checkout is left as it is. */
async function tighten(statePath: string): Promise<void> {
  try {
    await chmod(statePath, STATE_FILE_MODE);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EPERM' && code !== 'EROFS') throw e;
  }
}

/** The state file of `name`: the saved one, tightened, or the one its setup script writes now (recorded in `createdThisRun`). */
async function resolveState(config: AuthConfig, opts: AuthOptions, createdThisRun: Set<string>, name: string): Promise<string> {
  const entry = entryFor(config, name);
  const statePath = resolve(config.root, entry.storageState);
  if (existsSync(statePath)) {
    // a setup script that is not there is found now, not when a page first reaches the login page (2.3 #4)
    if (entry.setup) setupPathFor(config, name, entry.setup);
    await tighten(statePath);
    return statePath;
  }
  if (!entry.setup) {
    throw new ConfigError(
      `auth state "${name}": ${entry.storageState} does not exist and no setup script is configured. Run smokejumper auth from-chrome ${name} to save one, or add a setup script`,
    );
  }
  createdThisRun.add(name);
  await runSetup(config, opts, name, entry.setup, statePath);
  return statePath;
}

export function createAuthStates(config: AuthConfig, opts: AuthOptions): AuthStates & { refresh(name: string): Promise<string | null> } {
  const pending = new Map<string, Promise<string>>();
  const refreshed = new Map<string, Promise<string | null>>();
  // The names whose state this run created by running the setup script: a second sign-in would only repeat it (D206).
  const createdThisRun = new Set<string>();

  return {
    hasSetup: (name: string): boolean => entryFor(config, name).setup !== undefined,
    storageStatePath(name: string): Promise<string> {
      let p = pending.get(name);
      if (!p) {
        p = resolveState(config, opts, createdThisRun, name);
        pending.set(name, p);
        p.catch(() => pending.delete(name));
      }
      return p;
    },
    /**
     * Signs in again with the state's setup script, at most once per run however many pages ask (D141): the
     * saved state looked expired. Resolves to the state file's path, or null when the state has no setup script or
     * when this run just created the state with that script (D206).
     */
    refresh(name: string): Promise<string | null> {
      let p = refreshed.get(name);
      if (!p) {
        p = (async () => {
          const entry = entryFor(config, name);
          if (!entry.setup) return null;
          if (createdThisRun.has(name)) return null;
          const statePath = resolve(config.root, entry.storageState);
          await runSetup(config, opts, name, entry.setup, statePath);
          return statePath;
        })();
        refreshed.set(name, p);
      }
      return p;
    },
  };
}
