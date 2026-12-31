// The two environments of a CI job (D678).
import { HEADERS_ENV, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from '../io';

type Env = Io['env'];

/** The one variable a workflow gives a model key in, whatever the config calls it. */
export const KEY_ENV = 'SMOKEJUMPER_API_KEY';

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

/** The tokens of the runner, and the files through which a step talks to the steps after it, one of which holds a token. */
const OF_THE_RUNNER = [
  'GITHUB_TOKEN', 'GH_TOKEN', 'ACTIONS_RUNTIME_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL',
  'GITHUB_ENV', 'GITHUB_PATH', 'GITHUB_OUTPUT', 'GITHUB_STATE', 'GITHUB_STEP_SUMMARY',
];

/**
 * What the app that the job starts gets: no model key, no token, no headers of a protected preview and no way to the later steps.
 * This keeps them out of an app that prints its environment. It is no wall: the app runs as the same user in the same job. What the
 * config reads for `http` stays, since an app behind basic auth reads the same variable.
 */
export function appEnv(env: Env, config: ResolvedConfig): Env {
  const withheld = new Set([KEY_ENV, config.model.apiKeyEnv, HEADERS_ENV, ...OF_THE_RUNNER]);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !withheld.has(name)));
}
