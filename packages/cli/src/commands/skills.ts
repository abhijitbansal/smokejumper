import { stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { errorText } from '../error-text';
import type { Io } from '../io';
import { setOutcome, type SkillsFacts } from '../outcome';
import { installCommandLines, statusCommandLines } from '../skills/command-lines';
import {
  AGENTS_FOLDER,
  COMMANDS_FOLDER,
  bundledCommands,
  commandStatus,
  installCommands,
  type CommandBundle,
  type CommandResult,
  type CommandStatus,
  type FileKind,
} from '../skills/commands';
import {
  SKILL_AGENTS,
  installSkills,
  obsoleteSkillDirs,
  skillStatus,
  type InstallResult,
  type SkillAgent,
  type SkillStatus,
} from '../skills/install';
import { settleFolderLinks } from '../skills/folder-links';
import { linkedFolders } from '../skills/linked';
import { projectRoot } from '../skills/root';
import { jsonText, plainLine } from '../text';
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
/** Tests pass these; the defaults are bundledSkillsDir(), the `commands` and `agents` folders beside it, and cliVersion(). */
export interface SkillsDeps {
  sourceDir?: string;
  commandsDir?: string;
  agentsDir?: string;
  version?: string;
}

const AGENT_CHOICES = ['claude', 'agents', 'all'];
const OBSOLETE_NOTE = 'merged into smokejumper; delete it yourself';

interface Context {
  cwd: string;
  version: string;
  bundle: ReadonlyMap<string, SkillTree>;
  /** The Claude Code commands; empty when the package has none. */
  commands: CommandBundle;
  /** The Claude Code agent that reads the jobs of the economy level. */
  readers: CommandBundle;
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
  const commands = await bundledCommands(deps.commandsDir ?? join(dirname(sourceDir), 'commands'));
  const readers = await bundledCommands(deps.agentsDir ?? join(dirname(sourceDir), 'agents'));
  return { cwd, version: deps.version ?? cliVersion(), bundle, commands, readers };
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
      if (result.through !== undefined) return `unchanged ${path} (${dryRun ? 'would be' : 'already'} there through the link ${result.through})`;
      return `unchanged ${path}`;
    case 'skipped':
      if (result.reason === 'folder-linked') return `skipped ${path} (${result.through} is a link; nothing read or written)${result.hint === undefined ? '' : `: ${result.hint}`}`;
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
    // a folder name or a flag value in the message is outside text: one plain line (F13)
    io.err(`error: ${errorText((e as Error).message)}\n`);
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
    const { cwd, version, bundle, commands, readers } = await context(options, io, deps);
    const home = options.global === true ? homeOf(io) : null;
    if (home !== null && home.value === null) throw new Error(`--global needs the home directory, and ${home.variable} is not set`);
    const root = home === null ? await projectRoot(cwd) : (home.value as string);
    const dryRun = options.dryRun === true;
    const force = options.force === true;

    // Under a project, a folder that is a link is not written through (S1); in the home directory a link is the user's choice.
    const linked = home === null ? await linkedFolders(root) : undefined;
    const results = await settleFolderLinks(await installSkills(bundle, { root, agents, force, dryRun, version, linked }), { root, agents, bundle, linked });
    // The commands and the reader are for Claude Code only: `.claude/commands` and `.claude/agents`.
    const commandResults = agents.includes('claude') ? await installCommands(commands, { root, force, dryRun, version, linked }) : [];
    const readerResults = agents.includes('claude') ? await installCommands(readers, { root, force, dryRun, version, linked, kind: 'agents' }) : [];
    const obsolete = await obsoleteSkillDirs(bundle, root, agents, linked);
    setOutcome(io, 'skills', { changed: countChanged(results, [...commandResults, ...readerResults]) });
    // Paths are relative to the project root, and absolute under the home directory.
    const base = home === null ? root : null;
    const lines = [
      ...results.map((result) => installLine(result, shown(result.dir, base), dryRun)),
      ...installCommandLines(commandResults, shown(join(root, COMMANDS_FOLDER), base), dryRun),
      ...installCommandLines(readerResults, shown(join(root, AGENTS_FOLDER), base), dryRun, 'agents'),
      ...obsolete.map((dir) => obsoleteLine(shown(dir, base))),
    ];
    io.out(lines.map((line) => `${plainLine(line)}\n`).join(''));
    return 0;
  });
}

function countChanged(skills: readonly InstallResult[], commands: readonly CommandResult[]): number {
  const written = new Set(['installed', 'updated', 'removed']);
  return skills.filter((r) => written.has(r.outcome)).length + commands.filter((r) => written.has(r.outcome)).length;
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

/** The commands of one root: the project's (all rows) or the home directory's (only those that exist). */
interface CommandRows {
  kind: FileKind;
  scope: 'project' | 'home';
  /** The folder as shown: relative to the project root, absolute for the home directory. */
  folder: string;
  rows: CommandStatus[];
}

/**
 * What `skills status` found, by what `skills install` does with it: it writes a missing copy and updates an old one that was not
 * edited (in the project; the home folder needs `--global`), and leaves an edited one, which only `--force` replaces. An obsolete file
 * is none of these: install never removes it, so it is not counted (L2, L3). When the project holds copies for one agent only (the
 * commands are Claude Code's), a copy that is missing for the other is a choice and not a gap, and the install is offered for the one
 * agent only (R16).
 */
function statusFacts(rows: readonly StatusRow[], groups: readonly CommandRows[]): Pick<SkillsFacts, 'changed' | 'missing' | 'outdated' | 'edited' | 'outdatedHome' | 'installed' | 'installedHome' | 'agentOnly'> {
  const found = [
    ...rows.map(({ row, scope }) => ({ state: row.state as string, scope, agent: row.agent as SkillAgent })),
    ...groups.flatMap((g) => g.rows.map((row) => ({ state: row.state as string, scope: g.scope, agent: 'claude' as SkillAgent }))),
  ];
  const isHeld = (state: string): boolean => state === 'current' || state === 'outdated' || state === 'modified';
  const agents = SKILL_AGENTS.filter((agent) => found.some((f) => f.scope === 'project' && f.agent === agent && isHeld(f.state)));
  const agentOnly = agents.length === 1 ? (agents[0] as SkillAgent) : null;
  const count = (state: string, scope?: 'project' | 'home'): number => found.filter((f) => f.state === state && (scope === undefined || f.scope === scope)).length;
  const missing = found.filter((f) => f.state === 'missing' && f.scope === 'project' && (agentOnly === null || f.agent === agentOnly)).length;
  const held = (scope: 'project' | 'home'): number => count('current', scope) + count('outdated', scope) + count('modified', scope);
  const facts = { missing, outdated: count('outdated', 'project'), edited: count('modified'), outdatedHome: count('outdated', 'home'), installed: held('project'), installedHome: held('home') };
  return { ...facts, changed: facts.missing + facts.outdated + facts.edited + facts.outdatedHome, agentOnly };
}

async function commandRows(kind: FileKind, files: CommandBundle, root: string, scope: 'project' | 'home', linked?: ReadonlySet<string>): Promise<CommandRows> {
  const inProject = kind === 'commands' ? COMMANDS_FOLDER : AGENTS_FOLDER;
  const all = await commandStatus(files, { root, linked, kind });
  const rows = scope === 'home' ? all.filter((row) => row.state !== 'missing') : all;
  return { kind, scope, folder: scope === 'home' ? join(root, inProject) : inProject, rows };
}

function statusLine(row: SkillStatus, path: string, version: string): string {
  if (row.state === 'linked') return `linked ${path} (${row.through} is a link; not read)`;
  return `${row.state} ${path}${row.state === 'outdated' ? versionDetail(row.installedVersion, version) : ''}`;
}

function statusJson(version: string, rows: StatusRow[], obsolete: string[], groups: CommandRows[]): string {
  const skills = rows.map(({ row, scope, path }) => ({
    skill: row.skill,
    agent: row.agent,
    scope,
    path,
    state: row.state,
    installedVersion: row.installedVersion,
  }));
  const filesOf = (kind: FileKind) =>
    groups.filter((g) => g.kind === kind).flatMap(({ scope, folder, rows: found }) => found.map((row) => ({ file: row.file, scope, path: `${folder}/${row.file}`, state: row.state })));
  return `${jsonText({ version, skills, obsolete, commands: filesOf('commands'), agents: filesOf('agents') })}\n`;
}

export function runSkillsStatus(options: SkillsStatusOptions, io: Io, deps: SkillsDeps = {}): Promise<number> {
  return guarded(io, async () => {
    const { cwd, version, bundle, commands, readers } = await context(options, io, deps);
    const root = await projectRoot(cwd);
    const linked = await linkedFolders(root);
    const rows: StatusRow[] = (await skillStatus(bundle, { root, agents: SKILL_AGENTS, linked })).map((row) => ({
      row,
      scope: 'project',
      path: shown(row.dir, root),
    }));
    const obsolete = (await obsoleteSkillDirs(bundle, root, SKILL_AGENTS, linked)).map((dir) => shown(dir, root));
    const commandGroups = [await commandRows('commands', commands, root, 'project', linked), await commandRows('agents', readers, root, 'project', linked)];

    // A home copy is listed only when it exists, and never twice when the home directory is the project root.
    const home = homeOf(io).value;
    if (home !== null && resolve(home) !== resolve(root)) {
      for (const row of await skillStatus(bundle, { root: home, agents: SKILL_AGENTS })) {
        if (row.state !== 'missing') rows.push({ row, scope: 'home', path: row.dir });
      }
      obsolete.push(...(await obsoleteSkillDirs(bundle, home, SKILL_AGENTS)));
      commandGroups.push(await commandRows('commands', commands, home, 'home'), await commandRows('agents', readers, home, 'home'));
    }

    setOutcome(io, 'skills', statusFacts(rows, commandGroups));
    if (options.json === true) {
      io.out(statusJson(version, rows, obsolete, commandGroups));
      return 0;
    }
    const lines = [
      ...rows.map(({ row, path }) => statusLine(row, path, version)),
      ...commandGroups.flatMap((group) => statusCommandLines(group.rows, group.folder, group.kind)),
      ...obsolete.map(obsoleteLine),
    ];
    io.out(lines.map((line) => `${plainLine(line)}\n`).join(''));
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void, deps: SkillsDeps = {}): void {
  const skills = program.command('skills').description('install the bundled agent skills into a project, or check the installed copies');
  skills
    .command('install')
    .description('copy the bundled skills into .claude/skills and .agents/skills, and the Claude Code commands and reader agent into .claude/commands and .claude/agents (never overwrites a file you edited)')
    .option('--agent <name>', 'the agents to install for: claude, agents or all', 'all')
    .option('--global', 'install into the home directory (~/.claude/skills, ~/.agents/skills), not the project')
    .option('--force', 'replace installed files that differ from the bundled ones')
    .option('--dry-run', 'print what would be written and write nothing')
    .action(async (_opts: SkillsInstallOptions, cmd: Command) => {
      setCode(await runSkillsInstall(cmd.optsWithGlobals<SkillsInstallOptions>(), io, deps));
    });
  skills
    .command('status')
    .description('compare each installed skill, command and agent with the bundled one: current, outdated, modified or missing')
    .option('--json', 'print the result as JSON on stdout')
    .action(async (_opts: SkillsStatusOptions, cmd: Command) => {
      setCode(await runSkillsStatus(cmd.optsWithGlobals<SkillsStatusOptions>(), io, deps));
    });
}
