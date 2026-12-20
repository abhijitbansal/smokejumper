// Whether git would pick up a saved sign-in. A state file is a credential, and so is the temp file a killed run leaves.
import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { findGit, gitEnvFor } from '@smokejumper/spec';

/** `git check-ignore` exits 0 for an ignored path, 1 for one that is not, and 128 outside a work tree. */
const NOT_IGNORED = 1;
/** The command is done but for this line: a git that does not answer must not hold it. */
const GIT_TIMEOUT_MS = 2_000;

export interface GitCheck {
  env: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
}

/** Read from the index, `git check-ignore` asks the file system monitor of the repository's config, which is a command. */
const NO_COMMANDS_FROM_CONFIG = ['-c', 'core.fsmonitor=false'];

const isLeftOut = (path: string, { env, timeoutMs = GIT_TIMEOUT_MS }: GitCheck): Promise<boolean> =>
  new Promise((resolve) => {
    const cwd = dirname(path);
    // by an absolute path, never the bare name: a program named git in the state folder (the folder of a clone) must not run (D346 (5a)),
    // and with no PATH entry in that work tree
    const gitEnv = gitEnvFor(env, cwd);
    const git = findGit(gitEnv, cwd);
    // no git is not a finding
    if (git === null) return resolve(false);
    execFile(
      git,
      [...NO_COMMANDS_FROM_CONFIG, 'check-ignore', '--quiet', '--', path],
      { cwd, windowsHide: true, timeout: timeoutMs, env: gitEnv },
      // no work tree or no answer in time is not a finding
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
