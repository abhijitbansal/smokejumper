import { runNameProblem, RUN_NAME_RULE } from '@smokejumper/core';
import type { Io } from '../io';
import { plainLine } from '../text';

export const RUN_ID_ENV = 'SMOKEJUMPER_RUN_ID';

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
