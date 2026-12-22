// Where a config is looked for. A config decides which address is opened, what is sent with it and which sign-in script runs, and
// the file the lookup finds above the working directory is one that the person did not point at, so the walk up is careful: it starts from the real path, goes up through folders of the current user only (that
// others cannot write to), loads only a file of the current user (a link only when its target is under the same folder), stops at the
// folder that holds `.git` and at GIT_CEILING_DIRECTORIES, and does not walk on Windows. It only finds the file: it reads none.
import { lstat, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { findGitRoot } from './git-root';

/** The names of a config file, in lookup order (D428). */
export const CONFIG_NAMES: readonly string[] = ['smokejumper.config.yaml', 'smokejumper.config.yml'];
/**
 * The names of a config of 0.3, a code file. It is looked for after the YAML names of its folder, so that a command says that it is
 * no longer read and does not go on without the settings; beside a YAML config it is ignored.
 */
export const LEFTOVER_CONFIG_NAMES: readonly string[] = ['smokejumper.config.ts', 'smokejumper.config.mts', 'smokejumper.config.mjs', 'smokejumper.config.js'];
const LOOKED_FOR: readonly string[] = [...CONFIG_NAMES, ...LEFTOVER_CONFIG_NAMES];

/** What the lookup asks of the machine. Each has a default; a test gives its own, so no real second user or second platform is needed. */
export interface ConfigSeams {
  platform?: NodeJS.Platform;
  /** The user id of the process. The key given as `undefined` is a system that has none: no walk. */
  uid?: number | undefined;
  /** The environment that `GIT_CEILING_DIRECTORIES` is read from. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The user id of the owner of a file or folder, or null when it cannot be read. Default: `stat` (so a link counts as what it points at). */
  fileOwner?: (path: string) => Promise<number | null>;
  /** The permission bits and the group id of a folder, or null when they cannot be read. Default: `stat`. */
  fileMode?: (path: string) => Promise<{ mode: number; gid: number } | null>;
  /** The primary group id of the process. The key given as `undefined` is a system that has none: no group counts as the user's own. */
  gid?: number | undefined;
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

const defaultMode = async (path: string): Promise<{ mode: number; gid: number } | null> => {
  try {
    const info = await stat(path);
    return { mode: info.mode, gid: info.gid };
  } catch {
    return null;
  }
};

const WORLD_WRITE = 0o002;
const GROUP_WRITE = 0o020;

/** What the walk asks of the machine, with each seam filled in. */
interface Rules {
  uid: number;
  gid: number | undefined;
  fileOwner: (path: string) => Promise<number | null>;
  fileMode: (path: string) => Promise<{ mode: number; gid: number } | null>;
}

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

/**
 * Whether something of a config's name at `file` is the config of its folder: anything but a folder. A link to nothing, a pipe or
 * a device is one too, so that no command goes on without its settings; loading it says why it cannot be read.
 */
export async function isConfigEntry(file: string): Promise<boolean> {
  try {
    return !(await stat(file)).isDirectory();
  } catch {
    // `stat` follows a link: what is left is a link to nothing, or nothing at all
    return lstat(file).then(
      (info) => info.isSymbolicLink(),
      () => false,
    );
  }
}

/** The config of `dir`, a leftover one too: the first looked-for name that is one (`isConfigEntry`), or null. */
async function configFileIn(dir: string): Promise<string | null> {
  for (const name of LOOKED_FOR) {
    const file = join(dir, name);
    if (await isConfigEntry(file)) return file;
  }
  return null;
}

/**
 * The sentence that says why `dir` cannot be walked through, or null when it is the user's and others cannot write to it. Everyone
 * writing is refused whatever the sticky bit says: it only keeps another user from replacing a file of the user's, and a config
 * that is not there yet could be made by that user. A group that can write is refused unless it is the user's own private group
 * (the group id is the user id and the group of the process, as on systems with a group for each user, where umask 002 gives that
 * group write on the user's own folders); a shared group such as `staff` has other members, so it is refused.
 */
async function folderProblem(dir: string, rules: Rules): Promise<string | null> {
  const owner = await rules.fileOwner(dir);
  if (owner === null) return `the owner of ${dir} cannot be read`;
  if (owner !== rules.uid) return `${dir} is owned by another user`;
  const kind = await writeKind(dir, rules);
  if (kind === null) return null;
  return kind === 'unreadable' ? `the mode of ${dir} cannot be read` : `${dir} ${WRITE_WORDS[kind]}`;
}

const WRITE_WORDS = { everyone: 'can be written by everyone', group: 'can be written by its group, which is not your own' } as const;

/**
 * Who besides the user can write to `path` by its mode: everyone, or a group that is not the user's own private group; null when
 * nobody can, `unreadable` when the mode is not known. The same rule for a folder on the way and for the config file (F12).
 */
async function writeKind(path: string, rules: Rules): Promise<'unreadable' | 'everyone' | 'group' | null> {
  const info = await rules.fileMode(path);
  if (info === null) return 'unreadable';
  if ((info.mode & WORLD_WRITE) !== 0) return 'everyone';
  const privateGroup = info.gid === rules.gid && info.gid === rules.uid;
  return (info.mode & GROUP_WRITE) !== 0 && !privateGroup ? 'group' : null;
}

/** `path` is `folder` or lies under it (both real paths). */
function isUnder(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The sentence that says why the config `file` of `dir` is not taken, or null. A regular file of the user's that others cannot write
 * to (`writeKind`) is taken. A link is taken only when its target is such a file under the same folder, the user's as well, and no
 * folder between that folder and the target can be written to by others: a link to a file elsewhere would take settings that the folder
 * does not hold, and the path the person sees would not name it (F12: the file that is read is the target, so its mode and the
 * folders it lies in are the ones that count).
 */
async function fileProblem(file: string, dir: string, rules: Rules): Promise<string | null> {
  // what cannot be reached has no owner and no mode to ask for: a link to nothing, a link loop or a folder that is closed
  const unreachable = await stat(file).then(
    () => null,
    (e: NodeJS.ErrnoException) => e.code ?? 'unknown',
  );
  if (unreachable !== null) return unreachable === 'ENOENT' ? 'it is a link to nothing' : `it cannot be read (${unreachable})`;
  const owner = await rules.fileOwner(file);
  if (owner !== rules.uid) return owner === null ? `the owner of ${file} cannot be read` : 'it is owned by another user';
  let isLink: boolean;
  try {
    isLink = (await lstat(file)).isSymbolicLink();
  } catch {
    return `${file} cannot be read`;
  }
  const read = isLink ? await realOr(file) : file;
  const linkWhy = isLink ? await linkProblem(read, dir, rules) : null;
  if (linkWhy !== null) return linkWhy;
  const kind = await writeKind(read, rules);
  if (kind === null) return null;
  return kind === 'unreadable' ? `the mode of ${read} cannot be read` : `it ${WRITE_WORDS[kind]}`;
}

/** Why the `target` of a config link in `dir` is not taken: not under `dir`, not the user's, or in a folder that others can write to. */
async function linkProblem(target: string, dir: string, rules: Rules): Promise<string | null> {
  const folder = await realOr(dir);
  if (!isUnder(folder, target)) return `it is a link to ${target}, which is not under ${dir}`;
  const targetOwner = await rules.fileOwner(target);
  if (targetOwner !== rules.uid) return `its target ${target} is ${targetOwner === null ? 'of an owner that cannot be read' : 'owned by another user'}`;
  for (let between = dirname(target); between !== folder && isUnder(folder, between); between = dirname(between)) {
    const why = await folderProblem(between, rules);
    if (why !== null) return why;
  }
  return null;
}

/** The first config in the folders from the one above `start` up to `root`, or why none could be taken. */
async function searchAbove(start: string, root: string, rules: Rules): Promise<ConfigSearch> {
  for (let dir = dirname(start); ; dir = dirname(dir)) {
    const file = await configFileIn(dir);
    if (file !== null) {
      const why = await fileProblem(file, dir, rules);
      if (why !== null) return { file: null, found: null, lookedUpTo: root, stopped: `${file} was not loaded: ${why}` };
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
 * - it goes up only through folders that the current user owns and that others cannot write to (`cwd` itself too), and takes only
 *   a file that the user owns, which is a regular file or a link to a file of the user's under the same folder: a folder or file of
 *   another user stops it, with the reason (this is the class that git closed with `safe.directory`), and so does a folder that
 *   everyone can write to, or its group when that is not the user's own private group (`folderProblem`);
 * - it goes up into no folder that `GIT_CEILING_DIRECTORIES` names, and no further than the folder that holds `.git`, a folder or a
 *   file; with no `.git` above, only `cwd` counts;
 * - Windows has no such owner check, so there is no walk there, and none where the user id is not known.
 */
export async function findConfig(cwd: string, seams: ConfigSeams = {}): Promise<ConfigSearch> {
  const local = await configFileIn(cwd);
  if (local !== null) return { file: local, found: 'cwd', lookedUpTo: null };

  if ((seams.platform ?? process.platform) === 'win32') return stoppedBy('the folders above are not searched on Windows', cwd);
  const uid = 'uid' in seams ? seams.uid : process.getuid?.();
  if (uid === undefined) return stoppedBy('the folders above are not searched: the user id of this process is not known', cwd);
  const gid = 'gid' in seams ? seams.gid : process.getgid?.();
  const rules: Rules = { uid, gid, fileOwner: seams.fileOwner ?? defaultOwner, fileMode: seams.fileMode ?? defaultMode };
  const env = seams.env ?? process.env;

  let start: string;
  try {
    start = await realpath(cwd);
  } catch {
    return noWalk();
  }
  const startProblem = await folderProblem(start, rules);
  if (startProblem !== null) return stoppedBy(notSearched(startProblem), start);

  const ceilings = await ceilingFolders(env);
  const guard = async (parent: string): Promise<string | null> => {
    if (ceilings.has(parent)) return notSearched(`GIT_CEILING_DIRECTORIES names ${parent}`);
    const problem = await folderProblem(parent, rules);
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
  return searchAbove(start, found.root, rules);
}

/** True when a file with a config name stands in a folder from the one above `from` up to `root`, read with no rule applied (R12). */
async function configNameAbove(from: string, root: string): Promise<boolean> {
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    if ((await configFileIn(dir)) !== null) return true;
    if (dir === root || dirname(dir) === dir) return false;
  }
}

/**
 * A walk that did not happen, with the reason, but only when the reason matters: a repository is above `from` (a `.git` read with no
 * rule applied) and a file with a config name stands in a folder between them, up to the one that holds `.git` (names are looked for;
 * nothing is read). Where none is, the walk would have found nothing either way: a message that blamed a folder of another
 * user (`/Users`, `/var`) would say something about every project that has no repository, and "run it from the project root" would
 * hide `init` from a project that has no config at all. Where `from` holds the `.git` itself there is no folder above to search
 * either, and a new project there needs `init`. A folder that cannot be read is no proof that a config is there.
 */
async function stoppedBy(reason: string, from: string): Promise<ConfigSearch> {
  try {
    const { root } = await findGitRoot(from);
    if (root === null || root === from) return noWalk();
    return (await configNameAbove(from, root)) ? noWalk(reason) : noWalk();
  } catch {
    return noWalk();
  }
}
