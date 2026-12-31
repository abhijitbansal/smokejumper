/** The CI part of `smokejumper init`: where the workflow goes, what stands in the way, and what `--ci` writes and says (D612, D683). */
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { redactText } from '@smokejumper/core';
import { findGitRoot, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { loadProjectConfig } from '../project-config';
import { plainLine } from '../text';
import { cliVersion } from '../version';
import { appValues, ciAppFor, linesToAdd, pageFolders, REPORT_ONLY, whyNoApp, type CiApp } from './ci-app';
import { create, exists } from './files';
import { refusedTarget } from './targets';
import { renderWorkflow, WORKFLOW_FILE, type Trigger } from './workflow';
import { readProject, rel, textOf, type Project } from './workflow-project';

/** A workflow under the other ending is the same one: `init` writes no second beside it. */
const WORKFLOW_FILES = [WORKFLOW_FILE, WORKFLOW_FILE.replace(/yml$/, 'yaml')];
const SECRET = 'SMOKEJUMPER_API_KEY';
const GATE_IS_OFF = 'ci.gate is false, so CI only reports: look at the first results, then remove that line';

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
  /** false: this call wrote the config, with what the plan says */
  configExisted: boolean;
  plan: CiPlan;
}

export const CI_EVENTS = ['pull_request', 'push'] as const;
export type CiEvent = (typeof CI_EVENTS)[number];

/** What `init --ci` found out about the project before it writes a file. */
export interface CiPlan {
  project: Project;
  folders: string[];
  trigger: Trigger;
}

/** The default branch as the clone recorded it, or null. A linked worktree keeps it with the main one. Nothing is run. */
async function defaultBranch(root: string): Promise<string | null> {
  const linked = /^gitdir: (.+?)\s*$/.exec((await textOf(join(root, '.git'))) ?? '')?.[1];
  const own = linked === undefined ? join(root, '.git') : resolve(root, linked);
  const git = linked === undefined ? own : resolve(own, ((await textOf(join(own, 'commondir'))) ?? '.').trim());
  return /^ref: refs\/remotes\/origin\/([A-Za-z0-9._/-]+)\s*$/.exec((await textOf(join(git, 'refs/remotes/origin/HEAD'))) ?? '')?.[1] ?? null;
}

async function triggerOf(event: CiEvent, root: string): Promise<Trigger> {
  if (event === 'pull_request') return { on: event };
  const branch = await defaultBranch(root);
  return { on: event, branch: branch ?? 'main', assumed: branch === null ? 'the default branch could not be read, so this is main' : null };
}

export async function planCi(cwd: string, { root }: CiPlace, event: CiEvent): Promise<CiPlan> {
  return { project: await readProject(cwd, root), folders: await pageFolders(cwd), trigger: await triggerOf(event, root) };
}

/** What a config that `init --ci` creates has below `ci`: report only, and how the app starts when the project says it. */
export function ciValues({ project, folders }: CiPlan, baseURL: string): Record<string, string> {
  const app = ciAppFor(project, folders, baseURL);
  const values = app === null ? {} : Object.fromEntries(Object.entries(appValues(app)).map(([key, value]) => [`app.${key}`, value]));
  return { gate: `false  # ${REPORT_ONLY}`, ...values };
}

/** Prints the lines that a config that exists still needs. */
async function sayMissingApp(request: CiRequest, app: CiApp | null, say: (line: string) => void): Promise<void> {
  if (app === null) return;
  const hasBlock = /^ci\s*:/m.test(await readFile(join(request.cwd, request.configName), 'utf8').catch(() => ''));
  say(`fill in ci.app: ${hasBlock ? 'set these in the ci block of' : 'add these lines to'} ${request.configName}, which init does not change:`);
  for (const line of linesToAdd(app, hasBlock)) say(line);
}

export async function writeCiWorkflow(place: CiPlace, request: CiRequest, io: Io, say: (line: string) => void): Promise<void> {
  const shown = (file: string): string => plainLine(relative(request.cwd, join(place.root, file)).split('\\').join('/'));
  const there = await workflowThere(place);
  if (there !== null) {
    say(`skipped ${shown(there)} (already exists)`);
    if (!request.configExisted) say(GATE_IS_OFF);
    return;
  }
  const config = await configOf(io, request.cwdOption, request.configName);
  const { project, folders, trigger } = request.plan;
  const app = ciAppFor(project, folders, config?.baseURL ?? null);
  const isSet = config !== null && (config.ci.app.start ?? config.ci.app.serve ?? config.ci.app.url) !== undefined;
  const workflow = renderWorkflow({
    version: cliVersion(),
    project,
    trigger,
    noApp: isSet || app !== null ? null : { config: request.configName, why: whyNoApp(project) },
  });
  if (!(await create(place.root, WORKFLOW_FILE, workflow.text))) {
    say(`skipped ${shown(WORKFLOW_FILE)} (already exists)`);
    return;
  }
  say(`created ${shown(WORKFLOW_FILE)}`);
  for (const line of workflow.fillIn) say(`fill in ${line}`);
  if (request.configExisted && !isSet) await sayMissingApp(request, app, say);
  for (const line of workflow.check) say(`check ${line}`);
  for (const [key, mark] of request.configExisted ? [] : Object.entries(app?.marks ?? {})) say(`check ci.app.${key}: ${mark}`);
  for (const line of workflow.notes) say(line);
  if (!request.configExisted) say(GATE_IS_OFF);
  if (isSet) setOutcome(io, 'init', { ciReady: true });
  if (!place.inRepository) say('check the place of the workflow: this folder is not in a git repository, and GitHub reads workflows at the root of one only');
  say(
    config?.ci.ai === 'on'
      ? `ci.ai is on: create the repository secret ${SECRET} (Settings, Secrets and variables, Actions) before the first pull request; a fork gets no secret, and its run calls no model`
      : `to let CI call a model, set ci.ai: on and create the repository secret ${SECRET} (Settings, Secrets and variables, Actions)`,
  );
}
