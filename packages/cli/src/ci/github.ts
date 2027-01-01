// What `smokejumper ci` tells the job on GitHub (D680): the outputs of the step and the page of the job. Both only when GitHub names a
// file for them, so the same command says nothing about GitHub on a laptop.
import { appendFile, readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { NO_RESULT, PART_HEADING, type JobPart } from '@smokejumper/report';
import { ConfigError, shownName } from '@smokejumper/spec';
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
  /** it opened pages with a sign-in of `auth`, so its screens may show an account */
  signedIn: boolean;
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

interface SavedSignIn {
  name: string;
  /** absolute */
  path: string;
}

/**
 * The job saves the cache folder for later jobs, and GitHub lets a pull request from a fork restore what the default branch saved. So
 * neither a run, whose screens may show an account, nor a saved sign-in may be in it.
 */
function assertNothingPrivateIn(cache: string, runs: string, signIns: readonly SavedSignIn[]): void {
  const holds = (path: string): boolean => path === cache || path.startsWith(cache.endsWith(sep) ? cache : `${cache}${sep}`);
  const saved = signIns.find(({ path }) => holds(path));
  const what = holds(runs) ? `the runs (${runs})` : saved && `the saved sign-in ${shownName(saved.name)} (${saved.path})`;
  if (what) throw new ConfigError(`cache.dir (${cache}) holds ${what}, and the job keeps it in the cache of the repository, which a pull request from a fork can read. Give cache.dir a folder of its own`);
}

/** Writes the folders of the settings as outputs: what the job caches and uploads. */
export async function writeGitHubFolders({ specs, runs, cache }: CiSettings['folders'], env: Env, signIns: readonly SavedSignIn[] = []): Promise<void> {
  if (!env.GITHUB_OUTPUT) return;
  assertNothingPrivateIn(cache, runs, signIns);
  await writeOutputs(env.GITHUB_OUTPUT, { 'specs-path': inWorkspace(specs, env), 'cache-path': inWorkspace(cache, env), 'runs-path': inWorkspace(runs, env) });
}

/** The part of `both` that wrote no report while the other one did; null when there is none. */
function missingPart({ test, runs }: CiResult): JobPart | null {
  const [only] = runs;
  if (test !== 'both' || runs.length !== 1 || only === undefined) return null;
  return only.mode === 'run' ? 'crawl' : 'specs';
}

/** Which runs used a sign-in: the Action uploads none of them from a public repository. */
function signedInPart(runs: readonly CiRunResult[]): 'none' | 'both' | JobPart {
  const [first, second] = runs.filter((run) => run.signedIn);
  if (first === undefined) return 'none';
  return second === undefined ? partOf(first) : 'both';
}

/** The run of the job is the specs, or the crawl where only that was asked for; a crawl beside the specs has names of its own, also when the specs wrote no report. */
function outputsOf(result: CiResult, env: Env): Record<string, string> {
  const { exitCode, verdict, test, runs } = result;
  const missing = missingPart(result);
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
    ...(missing === null ? {} : { missing }),
    ...(runs.length === 0 ? {} : { 'signed-in': signedInPart(runs) }),
  };
}

const partOf = (run: CiRunResult): JobPart => (run.mode === 'crawl' ? 'crawl' : 'specs');

/** What the page of the job says: the summary of the one run, or each part of `both` under its heading, also the one that has none. */
async function pageText(result: CiResult): Promise<string> {
  const missing = missingPart(result);
  const parts = await Promise.all(result.runs.map(async (run) => ({ part: partOf(run), text: (await readFile(join(run.dir, 'summary.md'), 'utf8')).trimEnd() })));
  if (missing !== null) parts.push({ part: missing, text: NO_RESULT });
  const [first] = parts;
  if (parts.length < 2) return first === undefined ? '' : `${first.text}\n\n`;
  return parts.sort((a, b) => Number(a.part === 'crawl') - Number(b.part === 'crawl')).map(({ part, text }) => `# ${PART_HEADING[part]}\n\n${text}\n\n`).join('');
}

/** Writes the summary of each run to the page of the job and the results as outputs of the step, where GitHub asks for them. The outputs come last: nothing after them can still change the exit code. */
export async function writeGitHubFiles(result: CiResult, env: Env): Promise<void> {
  if (env.GITHUB_STEP_SUMMARY && result.runs.length > 0) await appendFile(env.GITHUB_STEP_SUMMARY, await pageText(result));
  if (env.GITHUB_OUTPUT) await writeOutputs(env.GITHUB_OUTPUT, outputsOf(result, env));
}
