// Whether git would pick up a saved sign-in. A state file is a credential, and so is the temp file a killed run leaves.
import { execFile } from 'node:child_process';
import { dirname } from 'node:path';

/** `git check-ignore` exits 0 for an ignored path, 1 for one that is not, and 128 outside a work tree. */
const NOT_IGNORED = 1;
/** The command is done but for this line: a git that does not answer must not hold it. */
const GIT_TIMEOUT_MS = 2_000;

export interface GitCheck {
  env: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
}

const GIT_VARIABLES_OF_THE_CALLER = /^(?:GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_CONFIG.*)$/i;

/**
 * `env` for a git that looks for the repository of the folder it runs in: a git hook sets these for its own, and the
 * answer would then be about that one. Every `GIT_CONFIG*` variable goes too (`GIT_CONFIG_COUNT` with its keys and values,
 * `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_GLOBAL`, ...): each can set `core.excludesFile` or `core.fsmonitor` for this run. A
 * person whose only ignore rule is in a global config named by `GIT_CONFIG_GLOBAL` is warned about a file that is in fact
 * ignored: a warning, never a refusal (F4, third security review of auth).
 */
function forThisFolder(env: GitCheck['env']): Record<string, string | undefined> {
  const kept = Object.entries(env).filter(([name]) => !GIT_VARIABLES_OF_THE_CALLER.test(name));
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: '0' };
}

/** Read from the index, `git check-ignore` asks the file system monitor of the repository's config, which is a command. */
const NO_COMMANDS_FROM_CONFIG = ['-c', 'core.fsmonitor=false'];

const isLeftOut = (path: string, { env, timeoutMs = GIT_TIMEOUT_MS }: GitCheck): Promise<boolean> =>
  new Promise((resolve) => {
    execFile(
      'git',
      [...NO_COMMANDS_FROM_CONFIG, 'check-ignore', '--quiet', '--', path],
      { cwd: dirname(path), windowsHide: true, timeout: timeoutMs, env: forThisFolder(env) },
      // no git, no work tree or no answer in time is not a finding
      (error) => resolve(error?.code === NOT_IGNORED),
    );
  });

/**
 * True when `statePath` lies in a git work tree that does not ignore it, or does not ignore a temp file beside it (the
 * shape writeStorageState uses). The folder of `statePath` must exist.
 */
export async function isExposedToGit(statePath: string, check: GitCheck): Promise<boolean> {
  const [state, partial] = await Promise.all([isLeftOut(statePath, check), isLeftOut(`${statePath}.0.tmp`, check)]);
  return state || partial;
}
