import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { InfraError } from './errors';

/** the id `createRunDir` gives every run: UTC `YYYYMMDD-HHMMSS` and 4 hex characters */
export const RUN_ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
export const RUN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const RUN_NAME_RULE =
  'a run name is 1 to 64 characters from a-z, 0-9, ".", "_" and "-", starts with a letter or a digit, is not "latest" or "latest.txt", and does not have the shape of a run id (YYYYMMDD-HHMMSS-xxxx)';

/** `RUN_NAME_RULE` when `name` cannot name a run group, else null. `latest.txt` is the pointer file of the layout. */
export function runNameProblem(name: string): string | null {
  if (!RUN_NAME_PATTERN.test(name)) return RUN_NAME_RULE;
  if (name === 'latest' || name === 'latest.txt' || RUN_ID_PATTERN.test(name)) return RUN_NAME_RULE;
  return null;
}

/** A run id: the UTC time of `now` as `YYYYMMDD-HHMMSS`, then 4 random hex characters. The one place an id is made (D342). */
export function newRunId(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

export interface CreatedRun {
  runId: string;
  runName: string | null;
  /** `<name>/<runId>` or `<runId>`, always with `/` */
  runRef: string;
  runDir: string;
}

/**
 * A named run goes to `<runsDir>/<name>/<runId>/`, an unnamed one to `<runsDir>/<runId>/`.
 * `<runsDir>/latest.txt` holds the `runRef`; `<runsDir>/<name>/latest.txt` holds the bare run id.
 * A bad name is refused before anything is created.
 */
export async function createRunDir(runsDir: string, name?: string): Promise<CreatedRun> {
  if (name !== undefined) {
    const problem = runNameProblem(name);
    if (problem) throw new InfraError(problem);
  }
  const runId = newRunId();
  const runName = name ?? null;
  const runRef = runName === null ? runId : `${runName}/${runId}`;
  const groupDir = runName === null ? runsDir : join(runsDir, runName);
  const runDir = join(groupDir, runId);
  await mkdir(runDir, { recursive: true });
  if (runName !== null) await writeFile(join(groupDir, 'latest.txt'), `${runId}\n`);
  await writeFile(join(runsDir, 'latest.txt'), `${runRef}\n`);
  return { runId, runName, runRef, runDir };
}
