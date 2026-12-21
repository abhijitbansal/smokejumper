import os from 'node:os';
import { runNameProblem, RUN_NAME_RULE } from '@smokejumper/core';
import { ConfigError, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from '../io';
import { plainLine } from '../text';

export const RUN_ID_ENV = 'SMOKEJUMPER_RUN_ID';

/**
 * `SMOKEJUMPER_RUN_ID_HOST`: `0` leaves the name out of every run id, whatever the config says (D374). The name in an id is
 * the user's (D409); the variable and the setting `runIdHost` keep their names from 0.3, when it was the computer's.
 */
export const RUN_ID_HOST_ENV = 'SMOKEJUMPER_RUN_ID_HOST';

/**
 * What `SMOKEJUMPER_RUN_ID_HOST` says: `{ off: true }` for `0`, `{ off: false }` when it is unset or empty (the config decides, as for
 * `SMOKEJUMPER_RUN_ID`; a CI file that writes a blank templated value must not fail every job, D374 as amended), else an error that lists the
 * accepted values. `1` and `false` stay errors: a value that looks like "on" never silently means "the config decides" (D374).
 */
export function runIdHostEnv(env: Io['env']): { off: boolean } | { error: string } {
  const value = env[RUN_ID_HOST_ENV];
  if (value === undefined || value === '') return { off: false };
  if (value === '0') return { off: true };
  return { error: `${RUN_ID_HOST_ENV} "${plainLine(value)}": the accepted values are 0 (leave your user name out of the run id), empty or unset (the config's runIdHost decides, default on)` };
}

/**
 * The user name of this process, as `whoami` prints it, or null when the user id has no entry in the password file (a
 * container): Node throws then, and a run has no name part, with no warning. Called on the default import so a test can
 * replace it.
 */
function userName(): string | null {
  try {
    return os.userInfo().username;
  } catch {
    return null;
  }
}

/**
 * The user name when it is on (`runIdHost`, and not `SMOKEJUMPER_RUN_ID_HOST=0`, which wins, D374), else null; a value of the
 * variable other than `0` throws a ConfigError (exit 2) (D339). The only place the name is read. A command that makes a run
 * folder passes it to `createRunDir` and `shareName`; a logged command passes it to `Session.setRunUser` for the name of its
 * own log file. No other use: `review` and `analyze` never put it into a run folder that exists.
 */
export function runUser(config: Pick<ResolvedConfig, 'runIdHost'>, env: Io['env']): string | null {
  const fromEnv = runIdHostEnv(env);
  if ('error' in fromEnv) throw new ConfigError(fromEnv.error);
  if (fromEnv.off) return null;
  return config.runIdHost ? userName() : null;
}

/**
 * The run name a command was given: `--run-id` wins; otherwise `SMOKEJUMPER_RUN_ID`, where an unset or empty value means
 * no name. A flag that is given is the only value read, so a bad variable in the environment of a whole CI job does not
 * stop a run that names itself. An empty flag value is an error, not "no name".
 */
export function runNameFrom(options: { runId?: string }, env: Io['env']): { name: string | undefined } | { error: string } {
  const fromFlag = options.runId !== undefined;
  const value = fromFlag ? options.runId : env[RUN_ID_ENV];
  if (value === undefined || (!fromFlag && value === '')) return { name: undefined };
  if (runNameProblem(value) !== null) return { error: `${fromFlag ? '--run-id' : RUN_ID_ENV} "${plainLine(value)}": ${RUN_NAME_RULE}` };
  return { name: value };
}
