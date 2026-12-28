/** The CI part of `smokejumper init`: where the workflow goes, what stands in the way, and what `--ci` writes and says (D612). */
import { join, relative } from 'node:path';
import { redactText } from '@smokejumper/core';
import { findGitRoot, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from '../io';
import { loadProjectConfig } from '../project-config';
import { plainLine } from '../text';
import { cliVersion } from '../version';
import { create, exists } from './files';
import { refusedTarget } from './targets';
import { renderWorkflow, WORKFLOW_FILE } from './workflow';
import { readProject, rel } from './workflow-project';

/** A workflow under the other ending is the same one: `init` writes no second beside it. */
const WORKFLOW_FILES = [WORKFLOW_FILE, WORKFLOW_FILE.replace(/yml$/, 'yaml')];
const SECRET = 'SMOKEJUMPER_API_KEY';

export interface CiPlace {
  /** the folder that holds `.github`: the root of the repository, else the folder `init` works in */
  root: string;
  inRepository: boolean;
}

export async function ciPlace(cwd: string): Promise<CiPlace> {
  const { root } = await findGitRoot(cwd);
  return { root: root ?? cwd, inRepository: root !== null };
}

/** Why `init --ci` writes nothing here: a folder name it cannot put in the file, or a target that is not a real file. */
export async function ciRefusal(cwd: string, { root }: CiPlace): Promise<string | null> {
  const folder = rel(root, cwd);
  if (/\$\{\{|[\x00-\x1f\x7f]/.test(folder)) {
    return `init --ci cannot write a workflow for a folder name with "\${{" or a control character in it: ${plainLine(folder)}. Nothing was written.`;
  }
  return refusedTarget(root, ['.github', '.github/workflows', ...WORKFLOW_FILES]);
}

/** The workflow that is there already, or null. */
export async function workflowThere({ root }: CiPlace): Promise<string | null> {
  for (const file of WORKFLOW_FILES) if (await exists(join(root, file))) return file;
  return null;
}

async function configOf(io: Io, cwd: string | undefined, name: string): Promise<ResolvedConfig | null> {
  try {
    return (await loadProjectConfig(io, { cwd, config: name })).config;
  } catch (e) {
    io.err(`warning: could not read the config for the workflow: ${plainLine(redactText((e as Error).message))}\n`);
    return null;
  }
}

export interface CiRequest {
  cwd: string;
  /** `--cwd` as typed, and the config file of the folder: how the config is loaded */
  cwdOption: string | undefined;
  configName: string;
}

export async function writeCiWorkflow(place: CiPlace, request: CiRequest, io: Io, say: (line: string) => void): Promise<void> {
  const shown = (file: string): string => plainLine(relative(request.cwd, join(place.root, file)).split('\\').join('/'));
  const there = await workflowThere(place);
  if (there !== null) {
    say(`skipped ${shown(there)} (already exists)`);
    return;
  }
  const config = await configOf(io, request.cwdOption, request.configName);
  const workflow = renderWorkflow({
    version: cliVersion(),
    project: await readProject(request.cwd, place.root),
    baseURL: config?.baseURL ?? null,
    specsDir: config === null || config.isSpecsDirFromEnv === true ? null : config.specsDir,
    runsDir: config?.runsDir ?? null,
  });
  if (!(await create(place.root, WORKFLOW_FILE, workflow.text))) {
    say(`skipped ${shown(WORKFLOW_FILE)} (already exists)`);
    return;
  }
  say(`created ${shown(WORKFLOW_FILE)}`);
  for (const line of workflow.fillIn) say(`fill in ${line}`);
  for (const line of workflow.check) say(`check ${line}`);
  if (!place.inRepository) say('check the place of the workflow: this folder is not in a git repository, and GitHub reads workflows at the root of one only');
  say(
    config?.ci.ai === 'on'
      ? `ci.ai is on: create the repository secret ${SECRET} (Settings, Secrets and variables, Actions) before the first pull request; a fork gets no secret, and its run calls no model`
      : `to let CI call a model, set ci.ai: on and create the repository secret ${SECRET} (Settings, Secrets and variables, Actions)`,
  );
}
