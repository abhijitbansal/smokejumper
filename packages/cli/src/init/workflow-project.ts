/**
 * What a project states about how it is installed, built and started, read from its own files for `init --ci` (D612). Nothing is
 * run, and no text of a file is carried further than this module: the answers are commands from a fixed set, a port, and the
 * names of folders that `workflow.ts` quotes.
 */
import { lstat, readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

export type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';

interface Manifest {
  scripts: Readonly<Record<string, string>>;
  dependencies: ReadonlySet<string>;
  manager: { name: Manager; major: number } | null;
}

export interface Project {
  /** the folder of the app from the root of the repository, with `/`; '' at the root */
  appDir: string;
  /** there is a package.json in the folder of the app */
  hasManifest: boolean;
  /** the folder of the lockfile the same way, or '' when there is none */
  installDir: string;
  /** the manager whose commands run the scripts */
  manager: Manager;
  /** yarn 2 or later */
  berry: boolean;
  /** why the install command cannot be told, or null */
  unknownInstall: string | null;
  /** what else the project lacks for the Action to run the smokejumper it lists, each as a sentence */
  lacking: string[];
  /** `packageManager` for pnpm/action-setup: the folder of the package.json that names pnpm, or null when none does */
  pnpmManifestDir: string | null;
  scripts: { build: boolean; start: string | null; preview: string | null };
  listsSmokejumper: boolean;
  /** the Node version file from the root, and the reason when it cannot be used */
  node: { file: string | null; tooOld: string | null };
}

const LOCKFILES: ReadonlyArray<readonly [string, Manager]> = [
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];

export async function isThere(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** The text of a real file, or null: a link is not followed, so nothing outside the repository is read. */
export async function textOf(path: string): Promise<string | null> {
  try {
    return (await lstat(path)).isFile() ? await readFile(path, 'utf8') : null;
  } catch {
    return null;
  }
}

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

async function manifestOf(dir: string): Promise<Manifest | null> {
  const text = await textOf(join(dir, 'package.json'));
  if (text === null) return null;
  let json: Record<string, unknown>;
  try {
    json = record(JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch {
    return null;
  }
  const scripts = Object.fromEntries(Object.entries(record(json.scripts)).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== ''));
  const dependencies = new Set(['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((field) => Object.keys(record(json[field]))));
  const named = typeof json.packageManager === 'string' ? /^(npm|pnpm|yarn|bun)@(\d+)/.exec(json.packageManager) : null;
  return { scripts, dependencies, manager: named === null ? null : { name: named[1] as Manager, major: Number(named[2]) } };
}

/** The folders from `cwd` up to `root`, both included. */
function foldersTo(cwd: string, root: string): string[] {
  const found = [cwd];
  for (let dir = cwd; dir !== root && dirname(dir) !== dir; ) {
    dir = dirname(dir);
    found.push(dir);
  }
  return found;
}

async function firstWith<T>(folders: readonly string[], read: (dir: string) => Promise<T | null>): Promise<{ dir: string; value: T } | null> {
  for (const dir of folders) {
    const value = await read(dir);
    if (value !== null) return { dir, value };
  }
  return null;
}

async function lockfilesIn(dir: string): Promise<Array<readonly [string, Manager]> | null> {
  const found: Array<readonly [string, Manager]> = [];
  for (const lock of LOCKFILES) if (await isThere(join(dir, lock[0]))) found.push(lock);
  return found.length === 0 ? null : found;
}

function whyUnknownInstall(locks: ReadonlyArray<readonly [string, Manager]>, named: Manager | null): string | null {
  const [first] = locks;
  if (first === undefined) return 'no lockfile was found (package-lock.json, pnpm-lock.yaml or yarn.lock)';
  if (new Set(locks.map(([, manager]) => manager)).size > 1) return `${locks.map(([file]) => file).join(' and ')} are both there`;
  if (named !== null && named !== first[1]) return `packageManager says ${named} and the lockfile is ${first[0]}`;
  if (first[1] === 'bun') return 'bun is not set up for you (add oven-sh/setup-bun, then bun install --frozen-lockfile)';
  return null;
}

/** The code names of the versions that are too old, `lts/iron`: they carry no number to compare. */
const OLD_CODE_NAME = /^lts\/(?:argon|boron|carbon|dubnium|erbium|fermium|gallium|hydrogen|iron)$/i;

/** smokejumper needs 22.18 or newer; a file that names an older one would fail the job at its first step. */
async function nodeOf(folders: readonly string[], root: string): Promise<Project['node']> {
  for (const dir of folders) {
    for (const name of ['.nvmrc', '.node-version']) {
      const text = await textOf(join(dir, name));
      if (text === null) continue;
      const version = /^v?(\d+)(?:\.(\d+))?/.exec(text.trim());
      const major = version === null ? null : Number(version[1]);
      const old = major !== null && (major < 22 || (major === 22 && version?.[2] !== undefined && Number(version[2]) < 18));
      if (old || OLD_CODE_NAME.test(text.trim())) return { file: null, tooOld: `${name} says ${version?.[0] ?? text.trim()}` };
      return { file: rel(root, join(dir, name)), tooOld: null };
    }
  }
  return { file: null, tooOld: null };
}

/** A path from the root of the repository, with `/` on every system. */
export const rel = (root: string, path: string): string => relative(root, path).split(sep).join('/');

export async function readProject(cwd: string, root: string): Promise<Project> {
  const folders = foldersTo(cwd, root);
  const app = await manifestOf(cwd);
  const lock = await firstWith(folders, lockfilesIn);
  const above = lock === null ? folders : foldersTo(lock.dir, root);
  const naming = await firstWith([...new Set([...above, ...folders])], async (dir) => (await manifestOf(dir))?.manager ?? null);
  const locks = lock?.value ?? [];
  const unknownInstall = whyUnknownInstall(locks, naming?.value.name ?? null);
  const family = unknownInstall === null ? locks[0]?.[1] : undefined;
  const installDir = lock?.dir ?? root;

  const yarnrc = family === 'yarn' ? await textOf(join(installDir, '.yarnrc.yml')) : null;
  const berry = family === 'yarn' && (yarnrc !== null || (naming?.value.major ?? 1) >= 2);
  const lacking =
    berry && !/^\s*nodeLinker:\s*['"]?node-modules/m.test(yarnrc ?? '')
      ? ["the Yarn linker: set nodeLinker: node-modules in .yarnrc.yml (the Action runs smokejumper from node_modules, which Plug'n'Play does not make)"]
      : [];

  let listsSmokejumper = false;
  for (const dir of folders) listsSmokejumper ||= (await manifestOf(dir))?.dependencies.has('smokejumper') === true;

  return {
    appDir: rel(root, cwd),
    hasManifest: await isThere(join(cwd, 'package.json')),
    installDir: lock === null ? '' : rel(root, lock.dir),
    // with no sure answer the scripts run through npm, which every runner has and which only runs them
    manager: family ?? 'npm',
    berry,
    unknownInstall,
    lacking,
    pnpmManifestDir: family === 'pnpm' && naming?.value.name === 'pnpm' ? rel(root, naming.dir) : null,
    scripts: { build: app?.scripts.build !== undefined, start: app?.scripts.start ?? null, preview: app?.scripts.preview ?? null },
    listsSmokejumper,
    node: await nodeOf(folders, root),
  };
}
