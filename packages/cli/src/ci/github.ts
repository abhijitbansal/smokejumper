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

/** Takes the two forms that GitHub reads as a command of the job out of a line whose text comes from the app or the config. */
export const withoutJobCommands = (line: string): string => line.replaceAll('::', ': :').replaceAll('##[', '## [');

export interface CiResult {
  /** what the job ends with */
  exitCode: CiExit;
  /** what the runs say, which differs from `exitCode` with `ci.gate: false` */
  verdict: CiExit;
  /** what was to run; null when that was not settled */
  test: CiSettings['test'] | null;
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

/** The run of the job is the specs, or the crawl where only that was asked for; a crawl beside the specs has names of its own, also when the specs wrote no report. */
function outputsOf({ exitCode, verdict, test, runs }: CiResult, env: Env): Record<string, string> {
  const main = runs.find((run) => test !== 'both' || run.mode === 'run');
  const beside = runs.find((run) => run !== main);
  const named = main ?? beside;
  return {
    'exit-code': String(exitCode),
    verdict: String(verdict),
    ...(main === undefined ? {} : { 'run-id': main.id, report: main.report, 'run-path': inWorkspace(main.dir, env) }),
    // an artifact name cannot hold `/`
    ...(named === undefined ? {} : { 'artifact-name': `smokejumper-${named.id.replaceAll('/', '-')}` }),
    ...(beside === undefined ? {} : { 'crawl-run-id': beside.id, 'crawl-report': beside.report, 'crawl-run-path': inWorkspace(beside.dir, env) }),
  };
}

/** Writes the summary of each run to the page of the job and the results as outputs of the step, where GitHub asks for them. The outputs come last: nothing after them can still change the exit code. */
export async function writeGitHubFiles(result: CiResult, env: Env): Promise<void> {
  for (const run of env.GITHUB_STEP_SUMMARY ? result.runs : []) {
    const heading = result.runs.length > 1 ? `# ${run.mode === 'crawl' ? 'Crawl' : 'Specs'}\n\n` : '';
    await appendFile(env.GITHUB_STEP_SUMMARY as string, `${heading}${(await readFile(join(run.dir, 'summary.md'), 'utf8')).trimEnd()}\n\n`);
  }
  if (env.GITHUB_OUTPUT) await writeOutputs(env.GITHUB_OUTPUT, outputsOf(result, env));
}
