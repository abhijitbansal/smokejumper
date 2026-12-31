// What `smokejumper ci` tells the job on GitHub (D680): the outputs of the step and the page of the job. Both only when GitHub names a
// file for them, so the same command says nothing about GitHub on a laptop.
import { appendFile, readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ConfigError } from '@smokejumper/spec';
import type { Io } from '../io';
import type { CiSettings } from './settings';

type Env = Io['env'];
export type CiExit = 0 | 1 | 2 | 3;

export interface CiRunResult {
  mode: 'run' | 'crawl';
  /** `<id>`, or `<name>/<id>` for a named run */
  id: string;
  /** absolute */
  dir: string;
  /** the report.json of the run, absolute */
  report: string;
  exitCode: number;
}

export interface CiResult {
  /** what the job ends with */
  exitCode: CiExit;
  /** what the runs say, which differs from `exitCode` with `ci.gate: false` */
  verdict: CiExit;
  /** the runs that wrote a report, the specs first */
  runs: CiRunResult[];
}

const realOrSame = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    // not made yet
    return path;
  }
};

/** `path` as a workflow step takes it: relative to the workspace. A folder outside it cannot be cached or uploaded. */
function inWorkspace(path: string, env: Env): string {
  const workspace = resolve(env.GITHUB_WORKSPACE || '.');
  for (const [root, target] of [[workspace, path], [realOrSame(workspace), realOrSame(path)]] as const) {
    const inner = relative(root, target);
    if (inner !== '..' && !inner.startsWith(`..${sep}`) && !isAbsolute(inner)) return inner === '' ? '.' : inner.split(sep).join('/');
  }
  throw new ConfigError(`${path} is outside the workspace of the job (${workspace}), so it can be neither cached nor uploaded. Correct the folder in the config`);
}

/** A line break in a value would start an output of its own, so such a value is refused and never written. */
async function writeOutputs(file: string, values: Readonly<Record<string, string>>): Promise<void> {
  for (const [name, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) throw new ConfigError(`the output ${name} of the job holds a line break, so it was not written`);
  }
  await appendFile(file, Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join(''));
}

/** Writes the folders of the settings as outputs: what the job caches and uploads. */
export async function writeGitHubFolders({ specs, runs, cache }: CiSettings['folders'], env: Env): Promise<void> {
  if (!env.GITHUB_OUTPUT) return;
  await writeOutputs(env.GITHUB_OUTPUT, { 'specs-path': inWorkspace(specs, env), 'cache-path': inWorkspace(cache, env), 'runs-path': inWorkspace(runs, env) });
}

/** The first run is the one of the job; a second one, the crawl beside the specs, has names of its own. */
function outputsOf({ exitCode, verdict, runs }: CiResult, env: Env): Record<string, string> {
  const [first, second] = runs;
  return {
    'exit-code': String(exitCode),
    verdict: String(verdict),
    // an artifact name cannot hold `/`
    ...(first === undefined ? {} : { 'run-id': first.id, report: first.report, 'artifact-name': `smokejumper-${first.id.replaceAll('/', '-')}`, 'run-path': inWorkspace(first.dir, env) }),
    ...(second === undefined ? {} : { 'crawl-run-id': second.id, 'crawl-report': second.report, 'crawl-run-path': inWorkspace(second.dir, env) }),
  };
}

/** Writes the results as outputs of the step, and the summary of each run to the page of the job, where GitHub asks for them. */
export async function writeGitHubFiles(result: CiResult, env: Env): Promise<void> {
  if (env.GITHUB_OUTPUT) await writeOutputs(env.GITHUB_OUTPUT, outputsOf(result, env));
  if (!env.GITHUB_STEP_SUMMARY) return;
  for (const run of result.runs) {
    await appendFile(env.GITHUB_STEP_SUMMARY, `${(await readFile(join(run.dir, 'summary.md'), 'utf8')).trimEnd()}\n\n`);
  }
}
