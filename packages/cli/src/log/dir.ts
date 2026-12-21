import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, unlinkSync, type Stats } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { RUN_ID_PATTERN } from '@smokejumper/core';
import { DEFAULT_LOG_KEEP } from '@smokejumper/spec';
import { LOG_HEAD } from './events';

/** How many log files `pruneLogs` leaves when the config does not say (`logs.keep`): the default of the config, defined once in `@smokejumper/spec`. */
export { DEFAULT_LOG_KEEP };

/** The number of logs to keep, whole: a fraction is cut down (0.5 is 0), a value that is not a finite number of 0 or more (-1, NaN, Infinity, none) is the default. */
export function normaliseKeep(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? Math.floor(value) : DEFAULT_LOG_KEEP;
}
/** A log written to less than this long ago may still be open in another command: pruning leaves it alone. */
export const PRUNE_MIN_AGE_MS = 60 * 60 * 1000;
const LOG_SUFFIX = '.jsonl';

/** SMOKEJUMPER_LOG_DIR when set and not empty, else `<home>/.smokejumper/logs` (HOME, or USERPROFILE on win32, from `env`), else null: no log, and nothing is printed. */
export function logDirFor(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): { dir: string } | { dir: null; why?: string } {
  const isAbs = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute;
  const own = env['SMOKEJUMPER_LOG_DIR'];
  if (own !== undefined && own !== '') {
    return isAbs(own) ? { dir: own } : { dir: null, why: 'SMOKEJUMPER_LOG_DIR must be an absolute path' };
  }
  const home = platform === 'win32' ? env['USERPROFILE'] : env['HOME'];
  // a home that is not a path from the root would put the log under whatever folder the command runs in
  if (home === undefined || home === '' || !isAbs(home)) return { dir: null };
  return { dir: join(home, '.smokejumper', 'logs') };
}

/** The error code of a failed file call, never its message (a message names paths and can hold text of the system). */
export function errorCode(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,24}$/.test(code) ? code : 'UNKNOWN';
}

/** Checks a folder that exists, and makes nothing: a real directory (lstat, never a link), and on POSIX owned by `uid` and not writable by group or others. */
export function checkLogDir(dir: string, platform: NodeJS.Platform, uid: number | undefined): { ok: true } | { ok: false; why: string } {
  let st: Stats;
  try {
    st = lstatSync(dir);
  } catch (e) {
    return { ok: false, why: errorCode(e) };
  }
  if (st.isSymbolicLink()) return { ok: false, why: `${dir} is a link` };
  if (!st.isDirectory()) return { ok: false, why: `${dir} is not a folder` };
  if (platform === 'win32') return { ok: true };
  if (uid !== undefined && st.uid !== uid) return { ok: false, why: `${dir} belongs to another user` };
  if ((st.mode & 0o022) !== 0) return { ok: false, why: `${dir} can be written by other users` };
  return { ok: true };
}

/** Makes the folder (0700, parents too), then `checkLogDir`. */
export function prepareLogDir(dir: string, platform: NodeJS.Platform, uid: number | undefined): { ok: true } | { ok: false; why: string } {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (e) {
    // a file (or a link) in the way is a refusal with its own text, not a bare code
    if (errorCode(e) !== 'EEXIST') return { ok: false, why: errorCode(e) };
  }
  return checkLogDir(dir, platform, uid);
}

export function isLogFileName(name: string): boolean {
  return name.endsWith(LOG_SUFFIX) && RUN_ID_PATTERN.test(name.slice(0, -LOG_SUFFIX.length));
}

/**
 * True when `path` is a regular file (never a link) that starts with `LOG_HEAD`, or holds no more than the start of it (a file
 * that was made and never fully written: an empty one, a failed first write, a run that was killed in between), and was last
 * written more than `PRUNE_MIN_AGE_MS` before `nowMs`.
 */
function isOldLog(path: string, nowMs: number): boolean {
  if (!lstatSync(path).isFile()) return false;
  // O_NOFOLLOW and O_NONBLOCK: a name swapped for a link or a pipe between the lstat and the open is not followed or waited for
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || nowMs - st.mtimeMs <= PRUNE_MIN_AGE_MS) return false;
    const head = Buffer.alloc(LOG_HEAD.length);
    const got = readSync(fd, head, 0, head.length, 0);
    // `got` is the whole head or less; a file longer than the head is read as far as the head, so it must be the head
    return LOG_HEAD.startsWith(head.toString('latin1', 0, got));
  } finally {
    closeSync(fd);
  }
}

/**
 * Removes the oldest log files beyond `keep` (by name, which starts with the UTC time). Only a regular file whose name passes
 * isLogFileName, whose first bytes are LOG_HEAD (or that is empty or holds only the start of it) and which was last written
 * more than PRUNE_MIN_AGE_MS before `nowMs` is removed: a log that another command is still writing, and the log a test is
 * about to read, are never removed.
 * Never throws; `keep` 0 removes nothing. Returns the names it removed.
 */
export function pruneLogs(dir: string, keep: number, nowMs: number): string[] {
  const removed: string[] = [];
  if (!Number.isFinite(keep) || Math.floor(keep) <= 0) return removed;
  let names: string[];
  try {
    names = readdirSync(dir).filter(isLogFileName).sort();
  } catch {
    return removed;
  }
  for (const name of names.slice(0, Math.max(0, names.length - Math.floor(keep)))) {
    try {
      const path = join(dir, name);
      if (!isOldLog(path, nowMs)) continue;
      unlinkSync(path);
      removed.push(name);
    } catch {
      // a file that vanished, or one that cannot be read or removed, is left: pruning is best effort
    }
  }
  return removed;
}
