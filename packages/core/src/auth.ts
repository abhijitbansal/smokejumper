import { existsSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import { ConfigError, type ResolvedConfig } from '@smokejumper/spec';
import type { AuthStates } from './types';

type SetupFn = (input: { page: Page; context: BrowserContext; baseURL: string }) => Promise<void>;

export function createAuthStates(
  config: Pick<ResolvedConfig, 'auth' | 'root'>,
  opts: { browser: Browser; baseURL: string },
): AuthStates {
  const pending = new Map<string, Promise<string>>();

  async function resolveState(name: string): Promise<string> {
    const entry = config.auth[name];
    if (!entry) {
      throw new ConfigError(
        `unknown auth state "${name}"; accepted names (config.auth keys): ${Object.keys(config.auth).join(', ') || '(none configured)'}`,
      );
    }
    const statePath = resolve(config.root, entry.storageState);
    if (existsSync(statePath)) return statePath;
    if (!entry.setup) {
      throw new ConfigError(
        `auth state "${name}": ${entry.storageState} does not exist and no setup script is configured`,
      );
    }
    const setupPath = resolve(config.root, entry.setup);
    if (!existsSync(setupPath)) throw new ConfigError(`auth state "${name}": setup script ${entry.setup} not found`);
    const mod = (await import(pathToFileURL(setupPath).href)) as { default?: SetupFn };
    if (typeof mod.default !== 'function') {
      throw new ConfigError(`auth setup ${entry.setup} must export a default async function ({ page, context, baseURL })`);
    }
    const context = await opts.browser.newContext({ baseURL: opts.baseURL });
    try {
      const page = await context.newPage();
      await mod.default({ page, context, baseURL: opts.baseURL });
      await mkdir(dirname(statePath), { recursive: true });
      const partial = `${statePath}.${process.pid}.tmp`;
      await context.storageState({ path: partial });
      await rename(partial, statePath);
    } finally {
      await context.close();
    }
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
  };
}
