import os from 'node:os';
import { runNameProblem, RUN_NAME_RULE } from '@smokejumper/core';
import type { ResolvedConfig } from '@smokejumper/spec';
import type { Io } from '../io';
import { plainLine } from '../text';

export const RUN_ID_ENV = 'SMOKEJUMPER_RUN_ID';

/**
 * The name of this computer when `runIdHost` is on, else null (D339). The only place the name is read. A command that makes a
 * run folder passes it to `createRunDir` and `shareName`; a logged command passes it to `Session.setRunHost` for the name of its own
 * log file. No other use: `review` and `analyze` never put it into a run folder that exists. Called on the default import so a test can replace it.
 */
export function runHost(config: Pick<ResolvedConfig, 'runIdHost'>): string | null {
  return config.runIdHost ? os.hostname() : null;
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
