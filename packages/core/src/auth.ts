import { existsSync } from 'node:fs';
import { chmod, mkdir, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import { ConfigError, type ResolvedConfig } from '@smokejumper/spec';
import { httpContextOptions, sendAccessTo } from './http-access';
import type { AuthStates } from './types';

type SetupFn = (input: { page: Page; context: BrowserContext; baseURL: string }) => Promise<void>;

/** A saved sign-in is a credential: readable by the owner only (D141). */
const STATE_FILE_MODE = 0o600;

export function createAuthStates(
  config: Pick<ResolvedConfig, 'auth' | 'root'> & Partial<Pick<ResolvedConfig, 'http'>>,
  opts: { browser: Browser; baseURL: string },
): AuthStates & { refresh(name: string): Promise<string | null> } {
  const pending = new Map<string, Promise<string>>();
  const refreshed = new Map<string, Promise<string | null>>();

  function entryFor(name: string): { storageState: string; setup?: string } {
    const entry = config.auth[name];
    if (!entry) {
      throw new ConfigError(
        `unknown auth state "${name}"; accepted names (config.auth keys): ${Object.keys(config.auth).join(', ') || '(none configured)'}`,
      );
    }
    return entry;
  }

  /** Runs the setup script in a fresh context and writes its storage state to `statePath`. */
  async function runSetup(name: string, setup: string, statePath: string): Promise<void> {
    const setupPath = resolve(config.root, setup);
    if (!existsSync(setupPath)) throw new ConfigError(`auth state "${name}": setup script ${setup} not found`);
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
      await mkdir(dirname(statePath), { recursive: true });
      const partial = `${statePath}.${process.pid}.tmp`;
      await context.storageState({ path: partial });
      await chmod(partial, STATE_FILE_MODE);
      await rename(partial, statePath);
    } finally {
      await context.close();
    }
  }

  async function resolveState(name: string): Promise<string> {
    const entry = entryFor(name);
    const statePath = resolve(config.root, entry.storageState);
    if (existsSync(statePath)) return statePath;
    if (!entry.setup) {
      throw new ConfigError(
        `auth state "${name}": ${entry.storageState} does not exist and no setup script is configured`,
      );
    }
    await runSetup(name, entry.setup, statePath);
    return statePath;
  }

  return {
    storageStatePath(name: string): Promise<string> {
      let p = pending.get(name);
      if (!p) {
        p = resolveState(name);
        pending.set(name, p);
        p.catch(() => pending.delete(name));
      }
      return p;
    },
    /**
     * Signs in again with the state's setup script, at most once per run however many pages ask (D141): the
     * saved state looked expired. Resolves to the state file's path, or null when the state has no setup script.
     */
    refresh(name: string): Promise<string | null> {
      let p = refreshed.get(name);
      if (!p) {
        p = (async () => {
          const entry = entryFor(name);
          if (!entry.setup) return null;
          const statePath = resolve(config.root, entry.storageState);
          await runSetup(name, entry.setup, statePath);
          return statePath;
        })();
        refreshed.set(name, p);
      }
      return p;
    },
  };
}
