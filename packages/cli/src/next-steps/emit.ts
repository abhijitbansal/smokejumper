import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { explicitConfigFile, findConfig, findGitRoot } from '@smokejumper/spec';
import { ciIsSet } from '../env';
import type { Io } from '../io';
import type { Outcome } from '../outcome';
import { nextSteps } from './index';
import { launcherPrefix } from './launcher';
import type { Given, Hint, HintContext } from './types';

/**
 * Whether the file `--config` names is there (it is never searched for), else whether the walk the commands make finds one, and
 * whether a safety rule stopped that walk where a config stands (`stopped`: a config that is there but not used, R5).
 */
async function configIsThere(cwd: string, named: string | undefined, io: Io): Promise<{ found: boolean; stopped: boolean }> {
  if (named === undefined) {
    const search = await findConfig(cwd, { platform: io.platform, env: io.env, ...(io.uid === undefined ? {} : { uid: io.uid }) });
    return { found: search.file !== null, stopped: search.file === null && search.stopped !== undefined };
  }
  try {
    return { found: (await stat(await explicitConfigFile(cwd, named))).isFile(), stopped: false };
  } catch {
    return { found: false, stopped: false };
  }
}

/**
 * What a hint reads of the machine, once: whether a config and a git repository are there for the working directory (the same walks
 * the commands make, which read no file's content and run no config), whether stderr is a terminal, and how the tool was started.
 */
export async function contextOf(io: Io, outcome: Outcome, given: Given): Promise<HintContext> {
  const cwd = resolve(io.cwd, given.cwd ?? '.');
  const there = outcome.hasConfig === true ? { found: true, stopped: false } : await configIsThere(cwd, given.config, io);
  const [git, prefix] = await Promise.all([
    findGitRoot(cwd),
    launcherPrefix({ env: io.env, cwd: io.cwd, platform: io.platform, ...(io.entryFile === undefined ? {} : { entryFile: io.entryFile }) }),
  ]);
  return {
    prefix,
    platform: io.platform,
    hasConfig: there.found,
    configStopped: there.stopped,
    hasGit: git.root !== null,
    terminal: io.stderrIsTTY === true,
    ci: ciIsSet(io.env),
    json: given.json,
    quiet: given.quiet,
    given: given.flags,
    ...(given.options === undefined ? {} : { options: given.options }),
    ...(given.cwd === undefined ? {} : { cwd: given.cwd }),
    ...(given.config === undefined ? {} : { config: given.config }),
  };
}

/**
 * The hints for a command that has ended. The cheap reasons for none (CI, `--json`, `--quiet`, a usage error) are checked before the
 * machine is read. A hint is advice: a failure to read the folder (a permission error on a parent) leaves the command's own result
 * as it was and prints no hint.
 */
export async function hintsFor(io: Io, outcome: Outcome, given: Given): Promise<Hint[]> {
  if (ciIsSet(io.env) || given.json || given.quiet || outcome.code === 2) return [];
  try {
    return nextSteps(outcome, await contextOf(io, outcome, given));
  } catch {
    return [];
  }
}
