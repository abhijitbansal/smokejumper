import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { InfraError } from './errors';

/** The longest computer part of a run id. */
const ID_HOST_MAX = 20;

/**
 * the id `createRunDir` gives every run: UTC `YYYYMMDD-HHMMSS`, then a short computer name when the run has one, then 4 hex
 * characters. Both shapes are valid: a run folder of 0.2 has no computer part (D339).
 */
export const RUN_ID_PATTERN = /^\d{8}-\d{6}-(?:[a-z0-9](?:[a-z0-9-]{0,18}[a-z0-9])?-)?[0-9a-f]{4}$/;
export const RUN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const RUN_NAME_RULE =
  'a run name is 1 to 64 characters from a-z, 0-9, ".", "_" and "-", starts with a letter or a digit, is not "latest" or "latest.txt", and does not have the shape of a run id (YYYYMMDD-HHMMSS-xxxx or YYYYMMDD-HHMMSS-<computer>-xxxx)';

/**
 * The part of a computer name that a file name may hold: the part before the first `.`, lowercase, every run of characters
 * outside `[a-z0-9]` as one `-`, `-` trimmed from both ends, cut to `max` and trimmed again. `null` when nothing is left.
 */
export function hostSlug(hostname: string, max: number): string | null {
  const label = hostname.split('.')[0] ?? '';
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');
  return slug === '' ? null : slug;
}

/** `RUN_NAME_RULE` when `name` cannot name a run group, else null. `latest.txt` is the pointer file of the layout. */
export function runNameProblem(name: string): string | null {
  if (!RUN_NAME_PATTERN.test(name)) return RUN_NAME_RULE;
  if (name === 'latest' || name === 'latest.txt' || RUN_ID_PATTERN.test(name)) return RUN_NAME_RULE;
  return null;
}

/**
 * A run id: the UTC time of `now` as `YYYYMMDD-HHMMSS`, the short name of the computer (`host`, the raw name; none when it is
 * null or has no letter or digit), then 4 random hex characters. The time stays first so ids order by time. The one place an
 * id is made (D342, D339); `core` never reads the computer's name, the caller passes it.
 */
export function newRunId(now: Date = new Date(), host: string | null = null): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const slug = host === null ? null : hostSlug(host, ID_HOST_MAX);
  return `${stamp}-${slug === null ? '' : `${slug}-`}${randomBytes(2).toString('hex')}`;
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
export async function createRunDir(
  runsDir: string,
  name?: string,
  opts: { host?: string | null | undefined; now?: Date | undefined } = {},
): Promise<CreatedRun> {
  if (name !== undefined) {
    const problem = runNameProblem(name);
    if (problem) throw new InfraError(problem);
  }
  const runId = newRunId(opts.now, opts.host ?? null);
  const runName = name ?? null;
  const runRef = runName === null ? runId : `${runName}/${runId}`;
  const groupDir = runName === null ? runsDir : join(runsDir, runName);
  const runDir = join(groupDir, runId);
  await mkdir(runDir, { recursive: true });
  if (runName !== null) await writeFile(join(groupDir, 'latest.txt'), `${runId}\n`);
  await writeFile(join(runsDir, 'latest.txt'), `${runRef}\n`);
  return { runId, runName, runRef, runDir };
}
