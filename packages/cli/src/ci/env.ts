// The two environments of a CI job (D678).
import { HEADERS_ENV, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from '../io';

type Env = Io['env'];

/** The one variable a workflow gives a model key in, whatever the config calls it. */
const KEY_ENV = 'SMOKEJUMPER_API_KEY';

/**
 * What the runs of the job read. The key of the workflow also gets the name in `model.apiKeyEnv`, unless that one is set, so the
 * client, the check for a missing key and the masking all find it there. Only `smokejumper ci` does this: a plain `run` never sends
 * this key to a provider whose config names another variable.
 */
export function runEnv(env: Env, config: ResolvedConfig): Env {
  const { apiKeyEnv } = config.model;
  const key = env[KEY_ENV];
  // GitHub gives a secret that does not exist as an empty text
  if (!key || env[apiKeyEnv]) return { ...env };
  return { ...env, [apiKeyEnv]: key };
}

/**
 * What the app that the job starts gets: no model key, no token and no headers of a protected preview. This keeps them out of an app
 * that prints its environment. It is no wall: the app runs as the same user in the same job.
 */
export function appEnv(env: Env, config: ResolvedConfig): Env {
  const withheld = new Set([KEY_ENV, config.model.apiKeyEnv, 'GITHUB_TOKEN', HEADERS_ENV]);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !withheld.has(name)));
}
