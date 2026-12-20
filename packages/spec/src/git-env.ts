// How smokejumper starts git in a folder that may be somebody else's repository (D295 F4, D346). A repository's config
// can name commands, and a git hook (or a parent git) sets variables that point git at another repository. It lives in
// `spec`, the one package `cli` and `impact` both import (D14), so every git the product starts is started this way.
import { accessSync, constants, existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { devNull } from 'node:os';
import { posix, win32 } from 'node:path';

/** Where a process started with no `PATH` looks (`_PATH_DEFPATH` of the C library, which libuv uses when the environment names none). */
const DEFAULT_POSIX_PATH = '/usr/bin:/bin';

/** A regular file that can be started: executable on POSIX, any file on Windows (the name carries the type). */
function isProgram(path: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The absolute path of the git that `env`'s PATH names, or null. Git is started by this path and never by the bare name, because a
 * bare name is looked up in the working directory of the child too, and that is the folder under test, which may be somebody else's
 * repository: libuv's Windows lookup searches the working directory before PATH (read in libuv, not run: D346 (5a)), and on POSIX a
 * PATH entry that is empty or relative (`.`, `bin`) means the working directory. So only an absolute entry is searched, and an entry
 * that names `cwd` itself is skipped. On Windows only `git.exe` and then `git.com` are tried, which is all libuv starts. With no PATH
 * at all a POSIX process searches `/usr/bin` and `/bin`. `isStartable` is a seam for a test that describes the file system.
 */
export function findGit(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
  isStartable: (path: string) => boolean = (path) => isProgram(path, platform),
): string | null {
  const windows = platform === 'win32';
  const api = windows ? win32 : posix;
  const pathKey = windows ? Object.keys(env).find((key) => key.toLowerCase() === 'path') : 'PATH';
  const path = (pathKey === undefined ? undefined : env[pathKey]) ?? (windows ? '' : DEFAULT_POSIX_PATH);
  const sameFolder = (a: string, b: string): boolean => (windows ? api.resolve(a).toLowerCase() === api.resolve(b).toLowerCase() : api.resolve(a) === api.resolve(b));
  for (const raw of path.split(windows ? ';' : ':')) {
    const entry = windows ? raw.trim().replace(/^"(.*)"$/s, '$1') : raw;
    if (entry === '' || !api.isAbsolute(entry) || sameFolder(entry, cwd)) continue;
    for (const name of windows ? ['git.exe', 'git.com'] : ['git']) {
      const candidate = api.join(entry, name);
      if (isStartable(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * The variables of the caller that change which repository git reads, what it finds in it, or how it reads a path. They are
 * the list of `git rev-parse --local-env-vars` (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, the object store, GIT_COMMON_DIR,
 * GIT_NAMESPACE, GIT_PREFIX, the replace, graft and shallow files, every `GIT_CONFIG*`), the four `GIT_*_PATHSPECS` switches
 * (`GIT_LITERAL_PATHSPECS` turns the `:/` of the status into a file name that matches nothing, so a dirty tree reads clean),
 * `GIT_ALLOW_PROTOCOL` and `GIT_PROTOCOL_FROM_USER` (the first overrides every `-c protocol.*.allow=never` guard), and
 * `GIT_ATTR_SOURCE` and `GIT_QUARANTINE_PATH`. `GIT_CONFIG*` includes `GIT_CONFIG_COUNT` with its keys and values,
 * `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_NOSYSTEM`: each can set `core.fsmonitor` or `core.excludesFile`
 * for this run. Case is ignored, as a Windows environment does. A person whose only ignore rule is in a global config named by
 * `GIT_CONFIG_GLOBAL` is warned about a file that is in fact ignored: a warning, never a refusal (F4, third security review
 * of auth).
 */
const VARIABLES_OF_THE_CALLER = new RegExp(
  `^(?:${[
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_IMPLICIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_QUARANTINE_PATH',
    'GIT_COMMON_DIR',
    'GIT_NAMESPACE',
    'GIT_PREFIX',
    'GIT_GRAFT_FILE',
    'GIT_NO_REPLACE_OBJECTS',
    'GIT_REPLACE_REF_BASE',
    'GIT_SHALLOW_FILE',
    'GIT_ATTR_SOURCE',
    'GIT_LITERAL_PATHSPECS',
    'GIT_GLOB_PATHSPECS',
    'GIT_NOGLOB_PATHSPECS',
    'GIT_ICASE_PATHSPECS',
    'GIT_ALLOW_PROTOCOL',
    'GIT_PROTOCOL_FROM_USER',
    'GIT_CONFIG.*',
  ].join('|')})$`,
  'i',
);

/**
 * `path` through its links when it exists, else as written: an entry that names the folder by another name is still the folder.
 * The file system is read only for the platform this runs on.
 */
function realOr(path: string, api: typeof posix, platform: NodeJS.Platform): string {
  if (platform !== process.platform) return api.resolve(path);
  try {
    return realpathSync(path);
  } catch {
    return api.resolve(path);
  }
}

/**
 * The work tree that holds `folder`: the nearest folder at or above it that holds a `.git` (a folder, or the file of a linked work
 * tree or a submodule), read without starting git; `folder` itself when none does. Run from a package of a monorepo, this is the
 * root of the repository, whose `node_modules/.bin` is the project's. This only feeds the PATH filter of `pathOutside`, which is a
 * precaution and not a boundary (D346 (5a): `PATH` belongs to the caller).
 */
function workTreeOf(folder: string, api: typeof posix, platform: NodeJS.Platform): string {
  const start = realOr(folder, api, platform);
  if (platform !== process.platform) return start;
  for (let dir = start; ; dir = api.dirname(dir)) {
    if (existsSync(api.join(dir, '.git'))) return dir;
    if (api.dirname(dir) === dir) return start;
  }
}

/**
 * The entries of `path` that are absolute and lie outside the work tree that holds `folder`, in their order and as written. An empty
 * entry, `.` or another relative entry is the working directory of whatever looks a name up, and git, its shell and a filter all
 * start in the project; an absolute entry in the work tree (`node_modules/.bin`, which `npx` and `pnpm exec` put in front) is
 * dropped too. Both sides are compared through their links, and on Windows in any case and with the quotes of an entry taken off.
 * This is a precaution, not a boundary: `PATH` and `GIT_EXEC_PATH` belong to the caller, who is trusted like the caller of any
 * program, and a layout this filter does not catch (an ancestor's `node_modules/.bin`, a case variant of a path on a case-insensitive
 * volume, `GIT_EXEC_PATH`) is not covered (D346 (5a), round 5).
 */
function pathOutside(path: string, folder: string, platform: NodeJS.Platform): string {
  const windows = platform === 'win32';
  const api = windows ? win32 : posix;
  const fold = (p: string): string => (windows ? p.toLowerCase() : p);
  const root = fold(workTreeOf(folder, api, platform));
  const kept = path.split(windows ? ';' : ':').filter((raw) => {
    const entry = windows ? raw.trim().replace(/^"(.*)"$/s, '$1') : raw;
    if (entry === '' || !api.isAbsolute(entry)) return false;
    const rel = api.relative(root, fold(realOr(entry, api, platform)));
    return rel === '..' || rel.startsWith(`..${api.sep}`) || api.isAbsolute(rel);
  });
  return kept.join(windows ? ';' : ':');
}

/**
 * `env` without the variables above; with GIT_TERMINAL_PROMPT=0, GIT_OPTIONAL_LOCKS=0 and GIT_NO_LAZY_FETCH=1; and with a PATH
 * that holds only the absolute entries outside the work tree that holds `folder` (where git starts), as a precaution so that a
 * bare name git or its shell looks up is less likely to lead into the project. What D346 (5a) claims is smaller: git itself is
 * resolved once to an absolute path (`findGit`), never from the current folder or the project folder, and `PATH` belongs to the
 * caller; the filter is not a boundary. With no entry left PATH is
 * empty, and `findGit` then finds no git, so no git starts with it (git would read an empty PATH as its own folder and the working
 * directory). GIT_CEILING_DIRECTORIES is kept (it can only make git find less), and so is GIT_DISCOVERY_ACROSS_FILESYSTEM: it names
 * where the caller keeps the repository, and never changes what git says about the one it found.
 */
export function gitEnvFor(
  env: Readonly<Record<string, string | undefined>>,
  folder: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> {
  const isPath = (name: string): boolean => (platform === 'win32' ? name.toLowerCase() === 'path' : name === 'PATH');
  const kept = Object.entries(env)
    .filter(([name]) => !VARIABLES_OF_THE_CALLER.test(name))
    .map(([name, value]): [string, string | undefined] => [name, isPath(name) && value !== undefined ? pathOutside(value, folder, platform) : value]);
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
}

/**
 * Every transport helper git ships (`git-remote-ext`, `-fd`, `-ftp`, `-ftps`, `-http`, `-https`, and the built-in `file`, `ssh`
 * and `git`), as of git 2.54. A repository's own `protocol.<name>.allow` is more specific than `protocol.allow` and would win
 * over it, so each name is given its own `never`.
 */
export const GIT_PROTOCOLS = ['file', 'ext', 'ssh', 'git', 'http', 'https', 'ftp', 'ftps', 'fd'] as const;

/**
 * The call that lists every filter driver of every config git reads (system, global, the repository's, an include), and what to do
 * with its answer. A filter (`filter.<name>.clean`, `smudge`, `process`) is a command that git starts when it must hash a file whose
 * stat changed (`status`, `diff HEAD`), and a filter the user installed is no safer than one the repository names: its bare program
 * name is looked up on PATH in the project, and git-lfs reads commands of its own from the repository's config (`lfs.extension.*`).
 * So no filter of any config runs (D346 (6)). The names cannot be in the fixed list of `GIT_GUARDS`, so a caller reads them
 * (`FILTER_LIST_ARGS`, exit 1 is "none") and puts `filterOffFlags(filterNamesOf(stdout))` in front of the subcommand.
 */
export const FILTER_LIST_ARGS: readonly string[] = ['config', '-z', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process|required)$'];

const FILTER_KEY = /^filter\.(.*)\.(?:clean|smudge|process|required)$/s;

/** The filter names in the NUL separated answer of `FILTER_LIST_ARGS`, each once. */
export function filterNamesOf(stdout: string): string[] {
  return [...new Set(stdout.split('\0').flatMap((key) => FILTER_KEY.exec(key)?.[1] ?? []))];
}

/**
 * The call that tells the `filter` attribute of each path on its standard input (NUL separated, relative to the top of the work
 * tree, where it runs). It reads the attribute files and starts no command. With every filter off, git hashes a file a filter covers
 * raw: a git-lfs file (`filter=lfs`) then hashes to what git stored only by chance, so one that reads modified in the work tree is
 * not compared; a file of any other filter is compared raw, so a filter a repository plants can only add changes (D346 (6), the
 * owner's ruling of 2026-12-20).
 */
export const FILTER_ATTR_ARGS: readonly string[] = ['check-attr', '-z', '--stdin', 'filter'];

/**
 * Of `paths` (relative to `top`), the ones that are a regular file in the work tree: git sends only a regular file through a filter,
 * so a link or a submodule that reads modified is compared without one, and is counted. A path that cannot be read is counted too.
 */
export function regularFilesIn(top: string, paths: readonly string[]): string[] {
  return paths.filter((path) => {
    try {
      return lstatSync(posix.join(top, path)).isFile();
    } catch {
      return false;
    }
  });
}

/** The filter git-lfs writes to `.gitattributes` (`git lfs track`): the one filter whose files are left out, not compared. */
const LFS_FILTER = 'lfs';

/** The paths, in the NUL separated `<path> filter <value>` answer of `FILTER_ATTR_ARGS`, whose filter attribute is exactly `lfs`. */
export function lfsPathsOf(stdout: string): string[] {
  const fields = stdout.split('\0');
  const paths: string[] = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] === LFS_FILTER) paths.push(fields[i] ?? '');
  }
  return paths;
}

/** The `-c` flags that switch off the filter commands of `names`, or null when a name cannot be passed with `-c`. */
export function filterOffFlags(names: readonly string[]): string[] | null {
  if (names.some((name) => name.includes('=') || name.includes('\n'))) return null;
  return names.flatMap((name) => [
    '-c',
    `filter.${name}.clean=`,
    '-c',
    `filter.${name}.smudge=`,
    '-c',
    `filter.${name}.process=`,
    '-c',
    `filter.${name}.required=false`,
  ]);
}

/**
 * Before the git subcommand: no command from the repository's config that is not named per repository (the file system monitor,
 * a hook), no index write, no pager, no transport, no replace ref. Filters are named per config, see `filterOffFlags`.
 * `GIT_NO_LAZY_FETCH` exists only from git 2.45.1, and an older git ignores it: in a
 * partial clone `status` could then fetch a missing object and start what the config names for the transport
 * (`remote.<name>.uploadpack`, `core.sshCommand`, the `ext::` transport, a credential helper) or open a connection to a host
 * the repository names. `protocol.allow=never` refuses every transport on any git from 2.12, and a `-c` value wins over the
 * repository's value of the same key. `GIT_ALLOW_PROTOCOL` of the caller would win over both, which is why `gitEnvFor` drops
 * it. `--no-replace-objects`: a replace ref (`refs/replace/<commit>`) of the repository makes git read another commit in the
 * place of `HEAD`, so `status` would call a tree clean that is not the commit the report names.
 */
export const GIT_GUARDS: readonly string[] = [
  '--no-pager',
  '--no-optional-locks',
  '--no-replace-objects',
  '-c',
  'core.fsmonitor=false',
  '-c',
  `core.hooksPath=${devNull}`,
  '-c',
  'protocol.allow=never',
  ...GIT_PROTOCOLS.flatMap((protocol) => ['-c', `protocol.${protocol}.allow=never`]),
];
