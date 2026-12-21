import { stat } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import {
  SKILL_AGENTS,
  installSkills,
  obsoleteSkillDirs,
  skillStatus,
  type InstallResult,
  type SkillAgent,
  type SkillStatus,
} from '../skills/install';
import { projectRoot } from '../skills/root';
import { bundledSkills, bundledSkillsDir, type SkillTree } from '../skills/tree';
import { cliVersion } from '../version';
import type { GlobalOptions } from './shared';

export interface SkillsInstallOptions extends GlobalOptions {
  agent?: string;
  global?: boolean;
  force?: boolean;
  dryRun?: boolean;
}
export interface SkillsStatusOptions extends GlobalOptions {
  json?: boolean;
}
/** Tests pass both; the defaults are bundledSkillsDir() and cliVersion(). */
export interface SkillsDeps {
  sourceDir?: string;
  version?: string;
}

const AGENT_CHOICES = ['claude', 'agents', 'all'];
const OBSOLETE_NOTE = 'merged into smokejumper; delete it yourself';

interface Context {
  cwd: string;
  version: string;
  bundle: ReadonlyMap<string, SkillTree>;
}

/** The working directory and the bundled skills; throws when either is unusable (the message becomes the `error:` line). */
async function context(options: GlobalOptions, io: Io, deps: SkillsDeps): Promise<Context> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  let isDirectory: boolean;
  try {
    isDirectory = (await stat(cwd)).isDirectory();
  } catch {
    throw new Error(`directory not found: ${cwd}`);
  }
  if (!isDirectory) throw new Error(`not a directory: ${cwd}`);
  const sourceDir = deps.sourceDir ?? bundledSkillsDir();
  const bundle = await bundledSkills(sourceDir);
  if (bundle.size === 0) throw new Error(`no bundled skills at ${sourceDir}`);
  return { cwd, version: deps.version ?? cliVersion(), bundle };
}

/** The home directory from the environment (never the operating system), or null when unset or empty. */
function homeOf(io: Io): { value: string | null; variable: string } {
  const variable = io.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const value = io.env[variable];
  return { value: value === undefined || value === '' ? null : value, variable };
}

/** Relative to `root` with `/` separators; absolute when `root` is null. */
function shown(path: string, root: string | null): string {
  return root === null ? path : relative(root, path).split(sep).join('/');
}

function installLine(result: InstallResult, path: string, dryRun: boolean): string {
  switch (result.outcome) {
    case 'installed':
      return `${dryRun ? 'would install' : 'installed'} ${path}`;
    case 'updated':
      return `${dryRun ? 'would update' : 'updated'} ${path}`;
    case 'unchanged':
      return `unchanged ${path}`;
    case 'skipped':
      if (result.reason === 'linked') return `skipped ${path} (a link to another folder; not written)`;
      if (result.modified.length === 0) return `skipped ${path} (not a folder; not written)`;
      return `skipped ${path} (modified; --force to replace): ${result.modified.join(', ')}`;
  }
}

function obsoleteLine(path: string): string {
  return `obsolete ${path} (${OBSOLETE_NOTE})`;
}

/** Runs a command body; any error it throws is one `error: <message>` line on stderr and exit code 2. */
async function guarded(io: Io, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (e) {
    io.err(`error: ${(e as Error).message}\n`);
    return 2;
  }
}

export function runSkillsInstall(options: SkillsInstallOptions, io: Io, deps: SkillsDeps = {}): Promise<number> {
  return guarded(io, async () => {
    const choice = options.agent ?? 'all';
    if (!AGENT_CHOICES.includes(choice)) {
      throw new Error(`--agent must be one of ${AGENT_CHOICES.join(', ')} (got "${choice}")`);
    }
    const agents: readonly SkillAgent[] = choice === 'all' ? SKILL_AGENTS : [choice as SkillAgent];
    const { cwd, version, bundle } = await context(options, io, deps);
    const home = options.global === true ? homeOf(io) : null;
    if (home !== null && home.value === null) throw new Error(`--global needs the home directory, and ${home.variable} is not set`);
    const root = home === null ? await projectRoot(cwd) : (home.value as string);
    const dryRun = options.dryRun === true;

    const results = await installSkills(bundle, { root, agents, force: options.force === true, dryRun, version });
    const obsolete = await obsoleteSkillDirs(bundle, root, agents);
    setOutcome(io, 'skills', { changed: results.filter((r) => r.outcome === 'installed' || r.outcome === 'updated').length });
    // Paths are relative to the project root, and absolute under the home directory.
    const base = home === null ? root : null;
    const lines = [
      ...results.map((result) => installLine(result, shown(result.dir, base), dryRun)),
      ...obsolete.map((dir) => obsoleteLine(shown(dir, base))),
    ];
    io.out(lines.map((line) => `${line}\n`).join(''));
    return 0;
  });
}

/** -1, 0 or 1 by the first three dot-separated numbers; null when either side does not start with a number. */
function compareVersions(a: string, b: string): -1 | 0 | 1 | null {
  const parts = (version: string): number[] | null => {
    const numbers = [0, 1, 2].map((index) => /^\d+/.exec(version.split('.')[index] ?? '0')?.[0]);
    return numbers.every((n) => n !== undefined) ? numbers.map(Number) : null;
  };
  const left = parts(a);
  const right = parts(b);
  if (left === null || right === null) return null;
  for (let i = 0; i < 3; i++) {
    if ((left[i] as number) !== (right[i] as number)) return (left[i] as number) < (right[i] as number) ? -1 : 1;
  }
  return 0;
}

function versionDetail(installed: string | null, bundled: string): string {
  if (installed === null) return '';
  const order = compareVersions(installed, bundled);
  if (order === -1) return ` (${installed} < ${bundled})`;
  if (order === 0) return ` (${installed}, another build)`;
  return ` (${installed} != ${bundled})`;
}

interface StatusRow {
  row: SkillStatus;
  scope: 'project' | 'home';
  path: string;
}

export function runSkillsStatus(options: SkillsStatusOptions, io: Io, deps: SkillsDeps = {}): Promise<number> {
  return guarded(io, async () => {
    const { cwd, version, bundle } = await context(options, io, deps);
    const root = await projectRoot(cwd);
    const rows: StatusRow[] = (await skillStatus(bundle, { root, agents: SKILL_AGENTS })).map((row) => ({
      row,
      scope: 'project',
      path: shown(row.dir, root),
    }));
    const obsolete = (await obsoleteSkillDirs(bundle, root, SKILL_AGENTS)).map((dir) => shown(dir, root));

    // A home copy is listed only when it exists, and never twice when the home directory is the project root.
    const home = homeOf(io).value;
    if (home !== null && resolve(home) !== resolve(root)) {
      for (const row of await skillStatus(bundle, { root: home, agents: SKILL_AGENTS })) {
        if (row.state !== 'missing') rows.push({ row, scope: 'home', path: row.dir });
      }
      obsolete.push(...(await obsoleteSkillDirs(bundle, home, SKILL_AGENTS)));
    }

    setOutcome(io, 'skills', { changed: rows.filter(({ row }) => row.state !== 'current').length });
    if (options.json === true) {
      const skills = rows.map(({ row, scope, path }) => ({
        skill: row.skill,
        agent: row.agent,
        scope,
        path,
        state: row.state,
        installedVersion: row.installedVersion,
      }));
      io.out(`${JSON.stringify({ version, skills, obsolete }, null, 2)}\n`);
      return 0;
    }
    const lines = [
      ...rows.map(({ row, path }) => `${row.state} ${path}${row.state === 'outdated' ? versionDetail(row.installedVersion, version) : ''}`),
      ...obsolete.map(obsoleteLine),
    ];
    io.out(lines.map((line) => `${line}\n`).join(''));
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void, deps: SkillsDeps = {}): void {
  const skills = program.command('skills').description('install the bundled agent skills into a project, or check the installed copies');
  skills
    .command('install')
    .description('copy the bundled skills into .claude/skills and .agents/skills (never overwrites a file you edited)')
    .option('--agent <name>', 'the agents to install for: claude, agents or all', 'all')
    .option('--global', 'install into the home directory (~/.claude/skills, ~/.agents/skills), not the project')
    .option('--force', 'replace installed files that differ from the bundled ones')
    .option('--dry-run', 'print what would be written and write nothing')
    .action(async (_opts: SkillsInstallOptions, cmd: Command) => {
      setCode(await runSkillsInstall(cmd.optsWithGlobals<SkillsInstallOptions>(), io, deps));
    });
  skills
    .command('status')
    .description('compare each installed skill with the bundled one: current, outdated, modified or missing')
    .option('--json', 'print the result as JSON on stdout')
    .action(async (_opts: SkillsStatusOptions, cmd: Command) => {
      setCode(await runSkillsStatus(cmd.optsWithGlobals<SkillsStatusOptions>(), io, deps));
    });
}
