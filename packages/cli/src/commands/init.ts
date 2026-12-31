import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { Command } from 'commander';
import { redactText } from '@smokejumper/core';
import { CONFIG_NAMES, findConfig, isConfigEntry, LEFTOVER_CONFIG_NAMES, withLegend } from '@smokejumper/spec';
import { errorText } from '../error-text';
import type { Io } from '../io';
import { startedAs } from '../next-steps/launcher';
import { setOutcome } from '../outcome';
import { loadProjectConfig } from '../project-config';
import {
  AUTH_SETUP_TEMPLATE,
  configTemplate,
  defaultBaseUrl,
  GITIGNORE_HEADER,
  GITIGNORE_LINES,
  INIT_FRAMEWORKS,
  type InitFramework,
} from '../init/templates';
import { CI_EVENTS, ciPlace, ciRefusal, ciValues, planCi, workflowThere, writeCiWorkflow, type CiEvent, type CiPlace, type CiPlan, type CiRequest } from '../init/ci';
import { create, errno, InitFileError, reason } from '../init/files';
import { refusedTarget } from '../init/targets';
import { WORKFLOW_FILE } from '../init/workflow';
import { plainLine } from '../text';
import type { GlobalOptions } from './shared';

export interface InitOptions extends GlobalOptions {
  framework?: string;
  printConfig?: boolean;
  ci?: boolean;
  on?: string;
}

const GITKEEP_FILE = 'smokejumper/specs/.gitkeep';
const SPECS_YAML_FILE = 'smokejumper/specs/specs.yaml';

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** The working directory's package.json: absent, unreadable, not JSON, or its parsed value. */
type PackageJson =
  | { state: 'missing' }
  | { state: 'unreadable'; reason: string }
  | { state: 'invalid'; message: string }
  | { state: 'parsed'; value: unknown };

async function readPackageJson(cwd: string): Promise<PackageJson> {
  let text: string;
  try {
    text = await readFile(join(cwd, 'package.json'), 'utf8');
  } catch (e) {
    return errno(e) === 'ENOENT' ? { state: 'missing' } : { state: 'unreadable', reason: reason(e) };
  }
  try {
    return { state: 'parsed', value: JSON.parse(text.replace(/^\uFEFF/, '')) };
  } catch (e) {
    return { state: 'invalid', message: (e as Error).message };
  }
}

/** The config `init` writes, whatever the package says: a YAML file is read and never run (D428). */
const CONFIG_FILE = 'smokejumper.config.yaml';

/**
 * The sign-in script is code: `.ts` when package.json says "type": "module", else `.mts` (D109). Node loads a .ts file in a
 * package without that field as an ES module only after a MODULE_TYPELESS_PACKAGE_JSON warning, on every run (and as CommonJS,
 * which fails, under "type": "commonjs"); an .mts file is always an ES module.
 */
function authSetupFileFor(pkg: PackageJson): string {
  const type = pkg.state === 'parsed' && typeof pkg.value === 'object' && pkg.value !== null ? (pkg.value as Record<string, unknown>).type : undefined;
  return type === 'module' ? 'smokejumper/auth.setup.ts' : 'smokejumper/auth.setup.mts';
}

interface Detection {
  framework: InitFramework;
  why: string;
  warning?: string;
}

/**
 * nextjs-app when package.json lists next (dependencies or devDependencies) and app/ or src/app/ is
 * a directory; a Next.js project without one stays generic (never the Vite adapter, whose package
 * often lists vite for its tests). Without next: astro when it lists astro, else vite when it lists
 * vite (Astro bundles Vite, so astro wins), else generic. D191.
 */
async function detectFramework(cwd: string, pkg: PackageJson): Promise<Detection> {
  if (pkg.state === 'missing') return { framework: 'generic', why: 'no package.json' };
  if (pkg.state === 'unreadable') {
    return { framework: 'generic', why: 'package.json could not be read', warning: `cannot read package.json (${pkg.reason}); using framework generic` };
  }
  if (pkg.state === 'invalid') {
    return { framework: 'generic', why: 'package.json could not be parsed', warning: `package.json is not valid JSON (${errorText(pkg.message)}); using framework generic` };
  }
  const lists = (name: string): boolean =>
    ['dependencies', 'devDependencies'].some((field) => {
      const deps = (pkg.value as Record<string, unknown> | null)?.[field];
      return typeof deps === 'object' && deps !== null && Object.hasOwn(deps, name);
    });
  if (!lists('next')) {
    if (lists('astro')) return { framework: 'astro', why: 'astro is a dependency' };
    if (lists('vite')) return { framework: 'vite', why: 'vite is a dependency' };
    return { framework: 'generic', why: 'next is not a dependency' };
  }
  for (const dir of ['app', 'src/app']) {
    if (await isDirectory(join(cwd, dir))) return { framework: 'nextjs-app', why: `next is a dependency and ${dir}/ exists` };
  }
  return { framework: 'generic', why: 'next is a dependency, but there is no app/ or src/app/ directory' };
}

/** Appends the missing ignore lines under a `# smokejumper` header, in the file's own line ending. */
async function updateGitignore(cwd: string): Promise<string> {
  const file = join(cwd, '.gitignore');
  let text: string | null = null;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if (errno(e) !== 'ENOENT') throw new InitFileError(`cannot read .gitignore: ${reason(e)}`);
  }
  // trim() also drops a leading byte order mark: U+FEFF is whitespace to JavaScript.
  const lines = new Set((text ?? '').split(/\r?\n/).map((l) => l.trim()));
  // A negation (`!.auth/`) is the user's own decision about that path: leave it alone.
  const missing = GITIGNORE_LINES.filter((l) => !lines.has(l) && !lines.has(`!${l}`));
  if (missing.length === 0) return `skipped .gitignore (already lists ${GITIGNORE_LINES.join(' and ')})`;
  const eol = text?.includes('\r\n') ? '\r\n' : '\n';
  const block = `${[GITIGNORE_HEADER, ...missing].join(eol)}${eol}`;
  try {
    if (text === null) {
      await writeFile(file, block, { flag: 'wx' });
      return `created .gitignore (added ${missing.join(', ')})`;
    }
    const lead = text === '' ? '' : text.endsWith('\n') ? eol : `${eol}${eol}`;
    await appendFile(file, `${lead}${block}`);
    return `updated .gitignore (added ${missing.join(', ')})`;
  } catch (e) {
    throw new InitFileError(`cannot write .gitignore: ${reason(e)}`);
  }
}

/**
 * True when a config of the project above `cwd` is the one commands use here: init then writes nothing and names it, with the way to
 * a config of its own (`--cwd`, which is a folder chosen on purpose, as the app of a monorepo). It only looks for the file: init
 * never reads the config of another folder. A leftover code config above is not replaced from here: the line names the folder to
 * run init in. A leftover in `cwd` itself is not a config for init, which writes the YAML file beside it. A walk that a safety rule stopped where a config stands above (`search.stopped` is only
 * set then) is a config that is there but not used: init writes nothing here either, says why, and names the way to a config of
 * this folder's own (R5). Where no config stands above, init goes on in `cwd`.
 */
async function configAbove(cwd: string, io: Io, say: (line: string) => void): Promise<boolean> {
  const search = await findConfig(cwd, { platform: io.platform, env: io.env, ...(io.uid === undefined ? {} : { uid: io.uid }) });
  // a file of `cwd` that init did not count as its config is a leftover, which the file init writes replaces
  if (search.found === 'cwd') return false;
  if (search.file === null) {
    if (search.stopped === undefined) return false;
    say(`skipped smokejumper.config.* (one stands above, but ${plainLine(search.stopped)})`);
    return true;
  }
  const path = plainLine(relative(cwd, search.file));
  if (!LEFTOVER_CONFIG_NAMES.includes(basename(search.file))) say(`skipped smokejumper.config.* (${path} is the config used here)`);
  // above `cwd`, so the folder of the path is only `..` steps and needs no quotes
  else say(`skipped ${CONFIG_FILE} (${path} is no longer read, configs are YAML since 0.4.0; run smokejumper init --cwd ${dirname(path)} to replace it)`);
  return true;
}

/** A config of 0.3 in the folder is not read once the YAML file is there: says so for each, and opens none. */
async function warnLeftovers(cwd: string, io: Io): Promise<void> {
  for (const name of LEFTOVER_CONFIG_NAMES) {
    if (await isConfigEntry(join(cwd, name))) io.err(`warning: ${name} is no longer read (configs are YAML since 0.4.0): copy your settings into ${CONFIG_FILE}, then delete it\n`);
  }
}

type Fail = (message: string) => number;

/** The framework `--framework` names, or none when it is not given; an exit code for a name that is not one. */
function chosenFramework(options: InitOptions, fail: Fail): { chosen: InitFramework | undefined } | number {
  if (options.framework === undefined) return { chosen: undefined };
  if (!(INIT_FRAMEWORKS as readonly string[]).includes(options.framework)) {
    return fail(`--framework must be one of ${INIT_FRAMEWORKS.join(', ')} (got "${options.framework}")`);
  }
  return { chosen: options.framework as InitFramework };
}

/** The directory init writes into; an exit code when it is not there or not a directory. */
async function workingDirectory(options: InitOptions, io: Io, fail: Fail): Promise<string | number> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  let isDir: boolean;
  try {
    isDir = (await stat(cwd)).isDirectory();
  } catch {
    return fail(`directory not found: ${cwd}`);
  }
  return isDir ? cwd : fail(`not a directory: ${cwd}`);
}

/** The name of the first config file that is in `cwd`, or null. A leftover code config is none. */
async function existingConfigName(cwd: string): Promise<string | null> {
  for (const name of CONFIG_NAMES) {
    if (await isConfigEntry(join(cwd, name))) return name;
  }
  return null;
}

/** Says that the config exists and is not rewritten, and which adapter `run --changed` will use. Never fails init. */
async function sayExistingConfig(options: InitOptions, io: Io, say: (line: string) => void, existing: string): Promise<void> {
  say(existing === CONFIG_FILE ? `skipped ${CONFIG_FILE} (already exists)` : `skipped ${CONFIG_FILE} (${existing} exists)`);
  // The config is not rewritten, so say which adapter `run --changed` will use. Never fails init.
  try {
    const { config } = await loadProjectConfig(io, { cwd: options.cwd, config: existing });
    if (config !== null) {
      say(`framework ${config.framework} (from ${existing})`);
      setOutcome(io, 'init', { framework: config.framework, startURL: config.baseURL });
    }
  } catch (e) {
    io.err(`warning: could not read the existing config to name its framework: ${plainLine(redactText((e as Error).message))}\n`);
  }
}

/** Writes the starter config for the chosen or the detected framework, and says so. */
async function createConfig(cwd: string, io: Io, say: (line: string) => void, pkg: PackageJson, chosen: InitFramework | undefined, authSetupFile: string, plan: CiPlan | null): Promise<void> {
  const detection: Detection = chosen === undefined ? await detectFramework(cwd, pkg) : { framework: chosen, why: 'from --framework' };
  if (detection.warning !== undefined) io.err(`warning: ${detection.warning}\n`);
  const configCreated = await create(cwd, CONFIG_FILE, configTemplate(detection.framework, authSetupFile, plan === null ? undefined : ciValues(plan, defaultBaseUrl(detection.framework))));
  setOutcome(io, 'init', { configCreated, framework: detection.framework, startURL: configCreated ? defaultBaseUrl(detection.framework) : null });
  say(configCreated ? `created ${CONFIG_FILE} (framework ${detection.framework}: ${detection.why})` : `skipped ${CONFIG_FILE} (already exists)`);
}

/** Writes the specs folder, the legend and the auth setup stub that init always offers, and the `.gitignore` lines. */
async function createScaffold(cwd: string, say: (line: string) => void, authSetupFile: string): Promise<void> {
  for (const [rel, content] of [
    [GITKEEP_FILE, ''],
    // the legend and no entry: the first `plan` appends its draft under it, and a file with only comments loads as no spec (D351)
    [SPECS_YAML_FILE, withLegend('', 'yaml', SPECS_YAML_FILE)],
    [authSetupFile, AUTH_SETUP_TEMPLATE],
  ] as const) {
    say((await create(cwd, rel, content)) ? `created ${rel}` : `skipped ${rel} (already exists)`);
  }

  say(await updateGitignore(cwd));
}

/** With `--ci`, the workflow; without it, one line that names the flag, unless the repository has the workflow. */
async function finishCi(place: CiPlace, request: Omit<CiRequest, 'plan'>, plan: CiPlan | null, io: Io, say: (line: string) => void): Promise<void> {
  if (plan !== null) await writeCiWorkflow(place, { ...request, plan }, io, say);
  else if ((await workflowThere(place)) === null) say(`no CI workflow written: ${await startedAs(io)} init --ci writes one for GitHub Actions`);
}

/**
 * `smokejumper init`: writes smokejumper.config.yaml (framework detected, or --framework),
 * smokejumper/specs/.gitkeep, smokejumper/specs/specs.yaml (the legend of the spec keys and no entry, D351) and
 * smokejumper/auth.setup.mts (`.ts` in a "type": "module" package), and appends the run-directory and auth-state lines to
 * .gitignore. With `--ci` it also writes the GitHub workflow of the project, at the root of the repository, and sets `ci` in a config it creates (D612, D683). It never
 * overwrites a file, and writes no config when a YAML one exists; each file it leaves alone is listed as
 * skipped. A leftover code config is left, with a warning (D428). Exit 0, or 2 on bad input or a file error.
 */
export async function runInit(options: InitOptions, io: Io): Promise<number> {
  const fail: Fail = (message) => {
    io.err(`error: ${errorText(message)}\n`);
    return 2;
  };
  if (options.config !== undefined) {
    return fail('init writes its config file into the working directory and takes no --config; use --cwd <dir>');
  }
  if (options.ci === true && options.printConfig === true) return fail('--ci and --print-config do not go together: --print-config writes nothing');
  if (options.on !== undefined && options.ci !== true) return fail('--on goes with --ci: it says when the workflow runs');
  const event = options.on ?? 'pull_request';
  if (!(CI_EVENTS as readonly string[]).includes(event)) return fail(`--on must be one of ${CI_EVENTS.join(', ')} (got "${event}")`);
  const framework = chosenFramework(options, fail);
  if (typeof framework === 'number') return framework;
  const { chosen } = framework;
  const cwd = await workingDirectory(options, io, fail);
  if (typeof cwd === 'number') return cwd;

  const say = (line: string) => io.out(`${line}\n`);
  try {
    const linked = await refusedTarget(cwd, ['package.json']);
    if (linked !== null) return fail(linked);
    const pkg = await readPackageJson(cwd);
    const authSetupFile = authSetupFileFor(pkg);
    if (options.printConfig === true) {
      const detection: Detection = chosen === undefined ? await detectFramework(cwd, pkg) : { framework: chosen, why: 'from --framework' };
      if (detection.warning !== undefined) io.err(`warning: ${detection.warning}\n`);
      io.out(configTemplate(detection.framework, authSetupFile));
      return 0;
    }
    const existing = await existingConfigName(cwd);
    if (existing === null && options.cwd === undefined && (await configAbove(cwd, io, say))) {
      if (options.ci === true) say(`skipped ${WORKFLOW_FILE} (run init --ci in the folder of the config)`);
      setOutcome(io, 'init', { configExisted: true, configAbove: true });
      return 0;
    }
    // a folder of the name is no config, and nothing can be written over it
    if (existing === null && (await isDirectory(join(cwd, CONFIG_FILE)))) {
      return fail(`${CONFIG_FILE} is a folder, so init cannot write the config there: move or remove it. Nothing was written.`);
    }
    // every path the scaffold reads or writes, before the first write
    const place = await ciPlace(cwd);
    const target =
      (await refusedTarget(cwd, ['smokejumper', 'smokejumper/specs', GITKEEP_FILE, SPECS_YAML_FILE, authSetupFile, '.gitignore'])) ??
      (options.ci === true ? await ciRefusal(cwd, place) : null);
    if (target !== null) return fail(target);
    setOutcome(io, 'init', { configExisted: existing !== null });
    const plan = options.ci === true ? await planCi(cwd, place, event as CiEvent) : null;
    if (existing !== null) await sayExistingConfig(options, io, say, existing);
    else {
      await createConfig(cwd, io, say, pkg, chosen, authSetupFile, plan);
      await warnLeftovers(cwd, io);
    }
    await createScaffold(cwd, say, authSetupFile);
    await finishCi(place, { cwd, cwdOption: options.cwd, configName: existing ?? CONFIG_FILE, configExisted: existing !== null }, plan, io, say);
    return 0;
  } catch (e) {
    return fail(e instanceof InitFileError ? e.message : `unexpected failure: ${(e as Error).message}`);
  }
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('init')
    .description('write a starter config, the specs folder, an auth setup stub and .gitignore lines (never overwrites)')
    .option('--framework <name>', 'impact-map adapter: nextjs-app, astro, vite or generic (default: detected from package.json and app/)')
    .option('--print-config', 'print the starter config to stdout and write nothing')
    .option('--ci', 'also write a GitHub workflow and the ci block of a new config, from the files and scripts of the project')
    .option('--on <pull_request|push>', 'when the workflow of --ci runs: on pull requests (default), or on a push to the default branch')
    .action(async (_opts: InitOptions, cmd: Command) => {
      setCode(await runInit(cmd.optsWithGlobals<InitOptions>(), io));
    });
}
