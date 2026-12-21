import { readlink, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { AGENT_SKILL_DIRS, SKILL_AGENTS, skillStatus, type InstallResult, type SkillAgent } from './install';
import type { SkillTree } from './tree';

/**
 * A skill under a folder of the project that is a link (`.claude/skills -> ../.agents/skills`, a set-up that projects use to share
 * skills) is never written through (S1). When the link leads to the skills folder of another agent of the same project, that folder
 * is where the skill lives: if this command installed it there, or it is there and up to date, the skipped target is "already there
 * through the link"; otherwise the line says what to do (F15). The exit code stays 0 for every one of them.
 */
const WRITTEN = new Set(['installed', 'updated', 'unchanged']);
const REMOVE_LINK = 'remove the link, or point it inside the project, to install here';

const slashed = (path: string): string => path.split(sep).join('/');
const isInside = (folder: string, path: string): boolean => {
  const rel = relative(folder, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** Where `<root>/<through>` leads: its real path, or for a link to a folder that is not there yet the path it names; null when it leads nowhere. */
async function leadsTo(realRoot: string, through: string): Promise<string | null> {
  const link = join(realRoot, through);
  try {
    return await realpath(link);
  } catch {
    // a link to a folder that this command has not made (a dry run): the path it names
  }
  try {
    return resolve(join(link, '..'), await readlink(link));
  } catch {
    return null;
  }
}

/** The agent whose skills folder holds `location` (a path relative to the root), or null. */
const agentOf = (location: string): SkillAgent | null => SKILL_AGENTS.find((agent) => location.startsWith(`${AGENT_SKILL_DIRS[agent]}/`)) ?? null;

interface Settle {
  root: string;
  realRoot: string;
  agents: readonly SkillAgent[];
  bundle: ReadonlyMap<string, SkillTree>;
  linked: ReadonlySet<string> | undefined;
  /** the real places of the skills that this run wrote or found as they should be */
  placed: ReadonlySet<string>;
}

/** What to say of one skipped target: `there` (it is, through the link), or the hint for the line. */
async function verdictOf(result: InstallResult, s: Settle): Promise<'there' | string> {
  const through = result.through as string;
  const rest = slashed(relative(s.root, result.dir)).slice(through.length);
  const folder = await leadsTo(s.realRoot, through);
  if (folder === null) return REMOVE_LINK;
  const location = join(folder, rest);
  if (s.placed.has(location)) return 'there';
  if (!isInside(s.realRoot, location)) return REMOVE_LINK;
  const shown = slashed(relative(s.realRoot, location));
  const agent = agentOf(shown);
  if (agent === null) return `it leads to ${shown}; remove the link, or point it at .agents/skills or .claude/skills`;
  if (s.agents.includes(agent)) return `it leads to ${shown}, which is skipped above`;
  const [there] = await skillStatus(s.bundle, { root: s.root, agents: [agent], ...(s.linked === undefined ? {} : { linked: s.linked }) }).then((rows) =>
    rows.filter((row) => row.skill === result.skill),
  );
  return there?.state === 'current' ? 'there' : `it leads to ${shown}; install there with --agent ${agent}`;
}

/**
 * The results of `installSkills`, with each target that was skipped because a folder above it is a link settled by where the link
 * leads: `unchanged` (with `through`) when the skill is there, else still skipped with a `hint`. Other results are returned as they were.
 */
export async function settleFolderLinks(
  results: readonly InstallResult[],
  options: { root: string; agents: readonly SkillAgent[]; bundle: ReadonlyMap<string, SkillTree>; linked: ReadonlySet<string> | undefined },
): Promise<InstallResult[]> {
  if (!results.some((r) => r.reason === 'folder-linked')) return [...results];
  const realRoot = await realpath(options.root);
  const placed = new Set(results.filter((r) => r.reason === undefined && WRITTEN.has(r.outcome)).map((r) => join(realRoot, relative(options.root, r.dir))));
  const settle: Settle = { ...options, realRoot, placed };
  const settled: InstallResult[] = [];
  for (const r of results) {
    if (r.reason !== 'folder-linked') {
      settled.push(r);
      continue;
    }
    const verdict = await verdictOf(r, settle);
    const { reason: _linked, ...rest } = r;
    settled.push(verdict === 'there' ? { ...rest, outcome: 'unchanged' } : { ...r, hint: verdict });
  }
  return settled;
}
