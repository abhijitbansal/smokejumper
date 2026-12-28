import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Which jobs of `ci.yml` a pull request needs, from the paths it changes. The rule is one way only: a path that is not known
 * to be harmless runs everything. The unit tests always run whole, so nothing here can drop one of them.
 */

/** Each package and the packages it imports, itself left out. `test/ci-plan.test.ts` holds it against the package files. */
const DEPENDS_ON: Readonly<Record<string, readonly string[]>> = {
  spec: [],
  core: ['spec'],
  checks: ['core', 'spec'],
  ai: ['core', 'spec'],
  impact: ['spec'],
  report: ['core'],
  cli: ['ai', 'checks', 'core', 'impact', 'report', 'spec'],
};
const PACKAGES = Object.keys(DEPENDS_ON).sort();

/** Texts and the site: no browser test, no eval and no type reads them (the unit tests do, and the site has its own workflow). */
const TEXT_FOLDERS = ['docs/', 'skills/', 'commands/', 'site/', '.changeset/', '.agents/'];
const TEXT_FILES = new Set(['README.md', 'CONTRIBUTING.md', 'AGENTS.md', 'CLAUDE.md', 'CHANGELOG.md', 'LICENSE']);

export const FULL_REASON = { unknown: 'the changed paths are not known', push: 'a push to main runs everything', stacked: 'the base is not main: moved to main later, it would bring the code of that base unchecked' } as const;

/** The conditional jobs of `ci.yml`. `unit` is not one of them: it always runs. */
export type Job = 'unit' | 'oldest' | 'types' | 'browser' | 'eval' | 'action';

export interface Plan {
  mode: 'texts' | 'packages' | 'full';
  reason: string;
  /** the packages whose browser tests run, sorted */
  packages: string[];
  code: boolean;
  evaluate: boolean;
}

/** The package itself and every package that imports it, directly or through another one. */
export function dependentsOf(name: string): string[] {
  const found = new Set([name]);
  for (let size = 0; size !== found.size; ) {
    size = found.size;
    for (const pkg of PACKAGES) if (DEPENDS_ON[pkg]?.some((dep) => found.has(dep))) found.add(pkg);
  }
  return [...found].sort();
}

const fullPlan = (reason: string): Plan => ({ mode: 'full', reason, packages: PACKAGES, code: true, evaluate: true });

const isText = (path: string): boolean => TEXT_FILES.has(path) || TEXT_FOLDERS.some((folder) => path.startsWith(folder) && path.length > folder.length);

/** The package of a source or test file, or null: a config, a new package or anything else in `packages/` is a shared part. */
function packageOf(path: string): string | null {
  const m = /^packages\/([^/]+)\/(?:src|test)\/./.exec(path);
  return m !== null && PACKAGES.includes(m[1] as string) ? (m[1] as string) : null;
}

/** `null`: the paths could not be read. */
export function planFor(paths: readonly string[] | null): Plan {
  if (paths === null || paths.length === 0) return fullPlan(FULL_REASON.unknown);
  const packages = new Set<string>();
  for (const path of paths) {
    const odd = path.split('/').includes('..');
    if (!odd && isText(path)) continue;
    const pkg = odd ? null : packageOf(path);
    if (pkg === null) return fullPlan(`${JSON.stringify(path)} is a shared part or not known to the plan`);
    for (const name of dependentsOf(pkg)) packages.add(name);
  }
  if (packages.size === 0) return { mode: 'texts', reason: 'only texts and the site changed', packages: [], code: false, evaluate: false };
  const names = [...packages].sort();
  return { mode: 'packages', reason: `the changed packages and what depends on them: ${names.join(', ')}`, packages: names, code: true, evaluate: true };
}

/**
 * The plan of one run. Only a pull request into `main` is judged by its own paths: one stacked on another branch keeps its
 * check when GitHub moves it to `main`, and then it brings everything of that branch with it.
 */
export function planOfRun(event: string | undefined, base: string | undefined, paths: () => readonly string[] | null): Plan {
  if (event !== 'pull_request') return fullPlan(FULL_REASON.push);
  return base === 'main' ? planFor(paths()) : fullPlan(FULL_REASON.stacked);
}

/** Seconds per browser test file, measured in CI (`scripts/ci-times.ts` writes the table). */
export type Times = Readonly<Record<string, number>>;

/** The browser test files of the packages (`null`: of all) and of `test/`, as paths from the root with `/`, sorted. */
export function browserTestFiles(root: string, packages: readonly string[] | null): string[] {
  const folders = [...(packages ?? PACKAGES).map((name) => `packages/${name}/test`), 'test'];
  return folders
    .flatMap((folder) => readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' }).map((name) => `${folder}/${name.split(sep).join('/')}`))
    .filter((file) => file.endsWith('.browser.test.ts') && !/\/(?:node_modules|dist)\/|\/test\/fixtures\//.test(file))
    .sort();
}

/** At most `count` lists of about the same time: the longest file first, each into the list with the least time so far. */
export function shardsOf(files: readonly string[], times: Times, count: number): string[][] {
  const known = files.flatMap((file) => times[file] ?? []).sort((a, b) => a - b);
  const middle = known[Math.floor(known.length / 2)] ?? 1;
  const timed = files.map((file) => ({ file, seconds: times[file] ?? middle }));
  timed.sort((a, b) => b.seconds - a.seconds || (a.file < b.file ? -1 : 1));
  const shards = Array.from({ length: Math.min(count, files.length) }, () => ({ files: [] as string[], seconds: 0 }));
  for (const { file, seconds } of timed) {
    const least = shards.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.files.push(file);
    least.seconds += seconds;
  }
  return shards.map((shard) => shard.files);
}

/** How many jobs the browser tests are split over. */
export const SHARDS = 6;
/** The Node of every run, and the oldest one the package supports, which the browser tests and the eval meet on `main` only (D524). */
const NODE = '24';
const OLDEST_NODE = '22.18.0';

export interface Outputs {
  run: Job[];
  nodes: string[];
  shards: Array<{ name: string; files: string }>;
}

export function outputsOf(plan: Plan, shards: readonly string[][], push: boolean): Outputs {
  // the names go through a shell variable into a command line, so nothing but a plain path may pass
  for (const file of shards.flat()) if (!/^[A-Za-z0-9._/-]+$/.test(file)) throw new Error(`a test file with a name CI cannot pass on: ${JSON.stringify(file)}`);
  if (plan.code && shards.length === 0) throw new Error('a change of code, and no browser test file was found');
  const run: Job[] = ['unit'];
  if (plan.code) run.push('oldest', 'types');
  if (shards.length > 0) run.push('browser');
  if (plan.evaluate) run.push('eval');
  // the Action runs the package built from this commit, so any change of code can break it
  if (plan.code) run.push('action');
  return {
    run,
    nodes: push ? [NODE, OLDEST_NODE] : [NODE],
    shards: shards.map((files, i) => ({ name: `${i + 1} of ${shards.length}`, files: files.join(' ') })),
  };
}

/**
 * The paths a pull request changes: GitHub checks out its merge into the base, so the first parent is the base. `null` when
 * HEAD is no merge or git fails. A rename counts as both names.
 */
export function changedPaths(root: string): string[] | null {
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('rev-parse', '--verify', 'HEAD^2');
    return git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD').split('\0').filter((path) => path !== '');
  } catch (e) {
    process.stderr.write(`cannot read the changed paths, so everything runs: ${(e as Error).message.split('\n')[0]}\n`);
    return null;
  }
}

function main(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const push = process.env.GITHUB_EVENT_NAME !== 'pull_request';
  const plan = planOfRun(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_BASE_REF, () => changedPaths(root));
  const times = JSON.parse(readFileSync(join(root, 'test', 'browser-times.json'), 'utf8')) as Times;
  const files = plan.code ? browserTestFiles(root, plan.packages) : [];
  const outputs = outputsOf(plan, shardsOf(files, times, SHARDS), push);
  process.stdout.write(`${plan.mode}: ${plan.reason}\njobs: ${outputs.run.join(', ')}; Node ${outputs.nodes.join(' and ')}; ${files.length} browser test files in ${outputs.shards.length} shards\n`);
  for (const shard of outputs.shards) process.stdout.write(`  ${shard.name}: ${shard.files}\n`);
  if (process.env.GITHUB_OUTPUT !== undefined) {
    appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${JSON.stringify(value)}\n`).join(''));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
