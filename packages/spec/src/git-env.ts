// How smokejumper starts git in a folder that may be somebody else's repository (D295 F4, D346). A repository's config
// can name commands, and a git hook (or a parent git) sets variables that point git at another repository. It lives in
// `spec`, the one package `cli` and `impact` both import (D14), so every git the product starts is started this way.
import { accessSync, constants, statSync } from 'node:fs';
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
 * `env` without the variables above; with GIT_TERMINAL_PROMPT=0, GIT_OPTIONAL_LOCKS=0 and GIT_NO_LAZY_FETCH=1.
 * GIT_CEILING_DIRECTORIES is kept (it can only make git find less), and so is GIT_DISCOVERY_ACROSS_FILESYSTEM: it names where
 * the caller keeps the repository, and never changes what git says about the one it found.
 */
export function gitEnvFor(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const kept = Object.entries(env).filter(([name]) => !VARIABLES_OF_THE_CALLER.test(name));
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
}

/**
 * Every transport helper git ships (`git-remote-ext`, `-fd`, `-ftp`, `-ftps`, `-http`, `-https`, and the built-in `file`, `ssh`
 * and `git`), as of git 2.54. A repository's own `protocol.<name>.allow` is more specific than `protocol.allow` and would win
 * over it, so each name is given its own `never`.
 */
export const GIT_PROTOCOLS = ['file', 'ext', 'ssh', 'git', 'http', 'https', 'ftp', 'ftps', 'fd'] as const;

/**
 * The call that lists the repository's filters, and what to do with its answer. A filter of the repository's config
 * (`filter.<name>.clean`, `smudge`, `process`) is a command that git starts when it must hash a file whose stat changed
 * (`status`, `diff HEAD`). The names cannot be in the fixed list of `GIT_GUARDS`, so a caller reads them (`FILTER_LIST_ARGS`, exit 1
 * is "none") and puts `filterOffFlags(filterNamesOf(stdout))` in front of the subcommand. `--show-scope` makes the answer a NUL
 * separated list of `<scope>`, `<key>` pairs (git 2.26 and later; measured on 2.54.0, an include file of the repository's config is
 * `local` too), so that `filterNamesOf` can tell the user's own filters from the repository's.
 */
export const FILTER_LIST_ARGS: readonly string[] = ['config', '-z', '--show-scope', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process|required)$'];

const FILTER_KEY = /^filter\.(.*)\.(?:clean|smudge|process|required)$/s;

/** The scopes of a config that the user, not the repository, controls: a filter named there is trusted (D346 (6)), git-lfs is one. */
const TRUSTED_SCOPES = new Set(['system', 'global']);

/**
 * The names of the filters to switch off, in the answer of `FILTER_LIST_ARGS`, each once: a name that has a key in any scope but
 * `system` and `global` (`local`, `worktree`, `command`, or a scope this code does not know), because the repository's config can
 * name a command for it. A name that only the user's own config defines stays on: git-lfs is such a filter, and with it off a
 * fresh clone of an LFS repository would read as changed.
 */
export function filterNamesOf(stdout: string): string[] {
  const fields = stdout.split('\0');
  const names = new Set<string>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const name = FILTER_KEY.exec(fields[i + 1] ?? '')?.[1];
    if (name !== undefined && !TRUSTED_SCOPES.has(fields[i] ?? '')) names.add(name);
  }
  return [...names];
}

/** The `-c` flags that switch off every filter command of the repository, or null when a name cannot be passed with `-c`. */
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
 * a hook), no index write, no pager, no transport, no replace ref. Filters are named per repository, see `filterOffFlags`.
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
