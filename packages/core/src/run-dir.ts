import { randomBytes } from 'node:crypto';
import { lstat, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { InfraError } from './errors';

/** The longest name part of a run id. */
const ID_USER_MAX = 20;

/**
 * the id `createRunDir` gives every run: UTC `YYYYMMDD-HHMMSS`, then a short name when the run has one, then 4 hex
 * characters. The name is the user's (D409); a run of 0.3 has the computer's there, and a run folder of 0.2 has no name
 * part (D339). All are valid.
 */
export const RUN_ID_PATTERN = /^\d{8}-\d{6}-(?:[a-z0-9](?:[a-z0-9-]{0,18}[a-z0-9])?-)?[0-9a-f]{4}$/;
export const RUN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const RUN_NAME_RULE =
  'a run name is 1 to 64 characters from a-z, 0-9, ".", "_" and "-", starts with a letter or a digit, is not "latest" or "latest.txt", and does not have the shape of a run id (YYYYMMDD-HHMMSS-xxxx or YYYYMMDD-HHMMSS-<user>-xxxx)';

/**
 * The part of a user name that a file name may hold: the whole name (of a `DOMAIN\user`, the user), lowercase, every run of
 * characters outside `[a-z0-9]` as one `-`, `-` trimmed from both ends, cut to `max` and trimmed again. `null` when nothing
 * is left.
 */
export function userSlug(user: string, max: number): string | null {
  const own = user.slice(user.lastIndexOf('\\') + 1);
  const slug = own.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');
  return slug === '' ? null : slug;
}

/** `RUN_NAME_RULE` when `name` cannot name a run group, else null. `latest.txt` is the pointer file of the layout. */
export function runNameProblem(name: string): string | null {
  if (!RUN_NAME_PATTERN.test(name)) return RUN_NAME_RULE;
  if (name === 'latest' || name === 'latest.txt' || RUN_ID_PATTERN.test(name)) return RUN_NAME_RULE;
  return null;
}

/**
 * A run id: the UTC time of `now` as `YYYYMMDD-HHMMSS`, the short name of the user (`user`, the raw name; none when it is
 * null or has no letter or digit), then 4 random hex characters. The time stays first so ids order by time. The one place an
 * id is made (D342, D339); `core` never reads the user's name, the caller passes it.
 */
export function newRunId(now: Date = new Date(), user: string | null = null): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const slug = user === null ? null : userSlug(user, ID_USER_MAX);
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
 * Refuses a folder on the way to the run that is a symbolic link: the runs folder, each folder between `root` and it (when
 * it is inside `root`), and the run group. A clone of somebody else's repository can commit such a link, and a run folder
 * written through it would land elsewhere (M-1 of the v0.3 security review). A folder that does not exist yet is fine.
 */
async function refuseLinkedFolders(runsDir: string, groupDir: string, root: string | undefined): Promise<void> {
  const inside = root === undefined ? null : relative(root, runsDir);
  const between: string[] = [];
  if (root !== undefined && inside !== null && inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)) {
    let at = root;
    for (const part of inside.split(sep)) {
      at = join(at, part);
      between.push(at);
    }
  } else {
    between.push(runsDir);
  }
  if (groupDir !== runsDir) between.push(groupDir);
  for (const folder of between) {
    const found = await lstat(folder).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
      throw e;
    });
    if (found?.isSymbolicLink()) {
      throw new InfraError(`${folder} is a symbolic link; smokejumper does not write through a link. Replace it with a real folder, or set runsDir in the config.`);
    }
  }
}

/** Writes `text` to `file` by a `wx` temporary file and a rename, so a link at `file` is replaced and never written through. */
async function replaceFile(file: string, text: string): Promise<void> {
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, text, { flag: 'wx' });
    await rename(temporary, file);
  } catch (e) {
    await unlink(temporary).catch(() => undefined);
    throw e;
  }
}

/**
 * A named run goes to `<runsDir>/<name>/<runId>/`, an unnamed one to `<runsDir>/<runId>/`.
 * `<runsDir>/latest.txt` holds the `runRef`; `<runsDir>/<name>/latest.txt` holds the bare run id.
 * A bad name is refused before anything is created. So is a runs folder (or a folder between `opts.root` and it, or the group
 * folder) that is a symbolic link; the two `latest.txt` files are replaced, never written through a link.
 * With `pointer: false` neither `latest.txt` is touched: the folder is for a command that writes no report, so `latest`
 * keeps naming a run that has one.
 */
export async function createRunDir(
  runsDir: string,
  name?: string,
  opts: { user?: string | null | undefined; now?: Date | undefined; root?: string | undefined; pointer?: boolean | undefined } = {},
): Promise<CreatedRun> {
  if (name !== undefined) {
    const problem = runNameProblem(name);
    if (problem) throw new InfraError(problem);
  }
  const runId = newRunId(opts.now, opts.user ?? null);
  const runName = name ?? null;
  const runRef = runName === null ? runId : `${runName}/${runId}`;
  const groupDir = runName === null ? runsDir : join(runsDir, runName);
  const runDir = join(groupDir, runId);
  await refuseLinkedFolders(runsDir, groupDir, opts.root);
  await mkdir(runDir, { recursive: true });
  if (opts.pointer === false) return { runId, runName, runRef, runDir };
  if (runName !== null) await replaceFile(join(groupDir, 'latest.txt'), `${runId}\n`);
  await replaceFile(join(runsDir, 'latest.txt'), `${runRef}\n`);
  return { runId, runName, runRef, runDir };
}
