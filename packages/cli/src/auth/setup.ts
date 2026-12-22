// What an `auth` command works on: the config, the state's name, the origins it keeps and the file it writes.
import { resolve } from 'node:path';
import { applyEnvHeaders, sayingWhy, shownName, type ResolvedConfig } from '@smokejumper/spec';
import type { AuthOptions } from '../commands/auth';
import type { Io } from '../io';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { useConfig, type Session } from '../session';
import { plainLine, redactTyped } from '../text';
import { keptOrigins } from './state';

export interface AuthTarget {
  config: ResolvedConfig;
  name: string;
  baseURL: string;
  origins: string[];
  statePath: string;
  /** `storageState` as the config writes it, for the saved line */
  stateFile: string;
}

/** `--base-url` as `run` takes it: http(s), without a trailing slash; null when it is neither. */
function baseUrlFrom(typed: string): string | null {
  try {
    const { protocol } = new URL(typed);
    return protocol === 'http:' || protocol === 'https:' ? typed.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

/** Reads the config, checks the name, applies --base-url and --origin. Every problem is one line for `error:` and exit 2. */
export async function authSetup(name: string, options: AuthOptions, io: Io, session?: Session): Promise<AuthTarget | { error: string }> {
  const { cwd, config: loaded, search } = await loadProjectConfig(io, { ...options, needed: true });
  if (!loaded) return { error: noConfigMessage(cwd, 'init', search) };
  // before `applyEnvHeaders`, which throws on a malformed SMOKEJUMPER_HEADERS: that error line must not hold a secret either
  useConfig(session, loaded, io.env);
  const config = applyEnvHeaders(loaded, io.env);
  const entry = Object.hasOwn(config.auth, name) ? config.auth[name] : undefined;
  if (!entry) {
    const accepted = Object.keys(config.auth).map(shownName).join(', ') || '(none configured)';
    return { error: sayingWhy(`unknown auth state "${plainLine(name)}"; accepted names (config.auth keys): ${accepted}`) };
  }
  const baseURL = options.baseUrl === undefined ? config.baseURL : baseUrlFrom(options.baseUrl);
  if (baseURL === null) return { error: `--base-url "${plainLine(redactTyped(options.baseUrl as string))}" is not an http(s) URL` };
  const kept = keptOrigins(baseURL, options.origin ?? []);
  if ('error' in kept) return kept;
  return {
    config,
    name,
    baseURL,
    origins: kept.origins,
    statePath: resolve(config.root, entry.storageState),
    stateFile: entry.storageState,
  };
}
