// Where a config is looked for. A config is code, and the file the lookup finds above the working directory is one that the person
// did not point at, so the walk up is careful: it starts from the real path, goes up through folders of the current user only,
// loads only a file of the current user, stops at the folder that holds `.git` and at GIT_CEILING_DIRECTORIES, and does not walk on
// Windows. It never runs anything: it finds the file. `loadConfig` imports it, after the caller has said which file it is.
import { existsSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { findGitRoot } from './git-root';

/** The names of a config file, in lookup order. */
export const CONFIG_NAMES: readonly string[] = ['smokejumper.config.ts', 'smokejumper.config.mts', 'smokejumper.config.mjs', 'smokejumper.config.js'];

/** What the lookup asks of the machine. Each has a default; a test gives its own, so no real second user or second platform is needed. */
export interface ConfigSeams {
  platform?: NodeJS.Platform;
  /** The user id of the process. The key given as `undefined` is a system that has none: no walk. */
  uid?: number | undefined;
  /** The environment that `GIT_CEILING_DIRECTORIES` is read from. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The user id of the owner of a file or folder, or null when it cannot be read. Default: `stat` (so a link counts as what it points at). */
  fileOwner?: (path: string) => Promise<number | null>;
}

export interface ConfigSearch {
  /** The config file, or null. A file of the working directory keeps the name the caller gave; one above is a real path. */
  file: string | null;
  /** Where it was: in the working directory, in a folder above it, named by the caller (`flag`, never found by `findConfig`), or nowhere. */
  found: 'cwd' | 'above' | 'flag' | null;
  /** The folder that holds `.git`, up to which the folders above were searched; null when they were not (no repository above, or the walk stopped). */
  lookedUpTo: string | null;
  /**
   * Why the walk stopped or a file was not loaded, when a safety rule said so. Whole text, for a message. With `lookedUpTo` set it is
   * a file that was found and refused; with `lookedUpTo` null it is a walk that stopped before it knew where the repository was.
   */
  stopped?: string;
}

const defaultOwner = async (path: string): Promise<number | null> => {
  try {
    return (await stat(path)).uid;
  } catch {
    return null;
  }
};

const noWalk = (stopped?: string): ConfigSearch => ({ file: null, found: null, lookedUpTo: null, ...(stopped === undefined ? {} : { stopped }) });
const notSearched = (why: string): string => `the folders above were not searched: ${why}`;

/** The real path of `path` when it exists, else the path as an absolute one. */
async function realOr(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return resolve(path);
  }
}

/**
 * The folders of `GIT_CEILING_DIRECTORIES`, as git reads it: a list of absolute paths split at `:`, the empty and the relative ones
 * left out. Each is kept by its real path and as written, so a link to a folder names the folder.
 */
async function ceilingFolders(env: Readonly<Record<string, string | undefined>>): Promise<Set<string>> {
  const out = new Set<string>();
  for (const entry of (env['GIT_CEILING_DIRECTORIES'] ?? '').split(':')) {
    if (entry === '' || !isAbsolute(entry)) continue;
    out.add(entry);
    out.add(await realOr(entry));
  }
  return out;
}

/** The text of the config of `dir`: the first of `CONFIG_NAMES` that is a file, or null. A folder named like a config is no config. */
async function configFileIn(dir: string): Promise<string | null> {
  for (const name of CONFIG_NAMES) {
    const file = join(dir, name);
    try {
      if ((await stat(file)).isFile()) return file;
    } catch {
      // not there, or not readable: not a config of this folder
    }
  }
  return null;
}

/** The sentence that says why `dir` cannot be walked through, or null when the user owns it. */
async function ownerProblem(dir: string, uid: number, fileOwner: (path: string) => Promise<number | null>): Promise<string | null> {
  const owner = await fileOwner(dir);
  if (owner === null) return `the owner of ${dir} cannot be read`;
  return owner === uid ? null : `${dir} is owned by another user`;
}

/** The first config in the folders from the one above `start` up to `root`, or why none could be taken. */
async function searchAbove(start: string, root: string, uid: number, fileOwner: (path: string) => Promise<number | null>): Promise<ConfigSearch> {
  for (let dir = dirname(start); ; dir = dirname(dir)) {
    const file = await configFileIn(dir);
    if (file !== null) {
      const owner = await fileOwner(file);
      if (owner !== uid) {
        const why = owner === null ? `the owner of ${file} cannot be read` : 'it is owned by another user';
        return { file: null, found: null, lookedUpTo: root, stopped: `${file} was not loaded: ${why}` };
      }
      return { file, found: 'above', lookedUpTo: root };
    }
    if (dir === root || dirname(dir) === dir) return { file: null, found: null, lookedUpTo: root };
  }
}

/**
 * Finds the config of a command run in `cwd`: the file of `cwd` itself, looked for as `loadConfig` always did and with none of the
 * rules below, else the one of the nearest folder above it, up to the folder that holds `.git`. The rules of the walk above `cwd`:
 *
 * - it starts from the real path of `cwd`, so a link into a project walks the project's folders;
 * - it goes up only through folders that the current user owns (`cwd` itself too), and takes only a file that the user owns: a
 *   folder or file of another user stops it, with the reason (this is the class that git closed with `safe.directory`);
 * - it goes up into no folder that `GIT_CEILING_DIRECTORIES` names, and no further than the folder that holds `.git`, a folder or a
 *   file; with no `.git` above, only `cwd` counts;
 * - Windows has no such owner check, so there is no walk there, and none where the user id is not known.
 */
export async function findConfig(cwd: string, seams: ConfigSeams = {}): Promise<ConfigSearch> {
  const local = CONFIG_NAMES.map((name) => join(cwd, name)).find((file) => existsSync(file));
  if (local !== undefined) return { file: local, found: 'cwd', lookedUpTo: null };

  if ((seams.platform ?? process.platform) === 'win32') return stoppedBy('the folders above are not searched on Windows', cwd);
  const uid = 'uid' in seams ? seams.uid : process.getuid?.();
  if (uid === undefined) return stoppedBy('the folders above are not searched: the user id of this process is not known', cwd);
  const fileOwner = seams.fileOwner ?? defaultOwner;
  const env = seams.env ?? process.env;

  let start: string;
  try {
    start = await realpath(cwd);
  } catch {
    return noWalk();
  }
  const startProblem = await ownerProblem(start, uid, fileOwner);
  if (startProblem !== null) return stoppedBy(notSearched(startProblem), start);

  const ceilings = await ceilingFolders(env);
  const guard = async (parent: string): Promise<string | null> => {
    if (ceilings.has(parent)) return notSearched(`GIT_CEILING_DIRECTORIES names ${parent}`);
    const problem = await ownerProblem(parent, uid, fileOwner);
    return problem === null ? null : notSearched(problem);
  };
  let found: Awaited<ReturnType<typeof findGitRoot>>;
  try {
    found = await findGitRoot(start, guard);
  } catch (error) {
    return stoppedBy(notSearched((error as Error).message), start);
  }
  if (found.root === null) return found.stopped === undefined ? noWalk() : stoppedBy(found.stopped, start);
  if (found.root === start) return noWalk();
  return searchAbove(start, found.root, uid, fileOwner);
}

/**
 * A walk that did not happen, with the reason, but only when the reason matters: a repository is above `from` (a `.git` read with no
 * rule applied, nothing run). Where none is, the walk would have found nothing either way, and a message that blamed a folder of
 * another user (`/Users`, `/var`) would say something about every project that has no repository.
 */
async function stoppedBy(reason: string, from: string): Promise<ConfigSearch> {
  try {
    return (await findGitRoot(from)).root === null ? noWalk() : noWalk(reason);
  } catch {
    return noWalk(reason);
  }
}
