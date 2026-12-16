// Whether git would pick up a saved sign-in. A state file is a credential, and so is the temp file a killed run leaves.
import { execFile } from 'node:child_process';
import { dirname } from 'node:path';

/** `git check-ignore` exits 0 for an ignored path, 1 for one that is not, and 128 outside a work tree. */
const NOT_IGNORED = 1;

const isLeftOut = (path: string): Promise<boolean> =>
  new Promise((resolve) => {
    execFile(
      'git',
      ['check-ignore', '--quiet', '--', path],
      { cwd: dirname(path), windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      // no git, or no work tree, is not a finding
      (error) => resolve(error?.code === NOT_IGNORED),
    );
  });

/**
 * True when `statePath` lies in a git work tree that does not ignore it, or does not ignore a temp file beside it (the
 * shape writeStorageState uses). The folder of `statePath` must exist.
 */
export async function isExposedToGit(statePath: string): Promise<boolean> {
  const [state, partial] = await Promise.all([isLeftOut(statePath), isLeftOut(`${statePath}.0.tmp`)]);
  return state || partial;
}
