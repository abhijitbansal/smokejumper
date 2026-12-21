import { lstat, mkdir, readlink, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { linkAbove } from './linked';
import {
  SKILL_MARKER_FILE,
  readMarker,
  readSkillTree,
  sameContent,
  subTree,
  treeSha256,
  type SkillMarker,
  type SkillTree,
} from './tree';

/** Install order: `agents` first, so a `.claude/skills/<x>` link to `.agents/skills/<x>` reads as unchanged. */
export const SKILL_AGENTS = ['agents', 'claude'] as const;
export type SkillAgent = (typeof SKILL_AGENTS)[number];
export const AGENT_SKILL_DIRS: Record<SkillAgent, string> = { agents: '.agents/skills', claude: '.claude/skills' };
/** Skill folders an older release installed under another name. Reported, never deleted. */
export const OBSOLETE_SKILLS: readonly string[] = ['smokejumper-review'];

export type InstallOutcome = 'installed' | 'updated' | 'unchanged' | 'skipped';
export interface InstallResult {
  skill: string;
  agent: SkillAgent;
  dir: string;
  outcome: InstallOutcome;
  /** `folder-linked`: a folder above the skill is a link; `through` names it. */
  reason?: 'modified' | 'linked' | 'folder-linked';
  /** The folder above the skill that is a link. On an `unchanged` result: the skill is there through it (F15). */
  through?: string;
  /** What to do about a `folder-linked` target, from `settleFolderLinks`. */
  hint?: string;
  modified: string[];
}
export interface InstallOptions {
  root: string;
  agents: readonly SkillAgent[];
  force: boolean;
  dryRun: boolean;
  version: string;
  /** Folders of the project that are links (`linkedFolders`); a skill under one is skipped. Absent for the home directory. */
  linked?: ReadonlySet<string>;
}
/** `linked`: a folder above the skill is a link, so nothing was read. */
export type SkillState = 'current' | 'outdated' | 'modified' | 'missing' | 'linked';
export interface SkillStatus {
  skill: string;
  agent: SkillAgent;
  dir: string;
  state: SkillState;
  installedVersion: string | null;
  through?: string;
}

type Bundle = ReadonlyMap<string, SkillTree>;

interface Target {
  skill: string;
  agent: SkillAgent;
  dir: string;
}

/** `.claude/skills/<skill>` of a target, with `/` separators. */
const relativeDir = (target: Target): string => `${AGENT_SKILL_DIRS[target.agent]}/${target.skill}`;

/** Skill names in code-unit order, then agents in install order. */
function targetsFor(bundle: Bundle, root: string, agents: readonly SkillAgent[]): Target[] {
  const ordered = SKILL_AGENTS.filter((agent) => agents.includes(agent));
  return [...bundle.keys()].sort().flatMap((skill) =>
    ordered.map((agent) => ({ skill, agent, dir: join(root, AGENT_SKILL_DIRS[agent], skill) })),
  );
}

/**
 * Skill trees an earlier release told users to copy by hand, so those copies carry no marker. Hash and paths are of
 * `git show v0.1.0:skills/smokejumper/SKILL.md` (D272). A copy that hashes to one is an old pristine copy, not an edit.
 */
const HAND_COPY_RELEASES: Record<string, readonly SkillMarker[]> = {
  smokejumper: [
    { version: '0.1.0', sha256: '44961478745730aa0f9c5d9442fe267c324176914cf9e50ef238fc42cc363265', files: ['SKILL.md'] },
  ],
};

/** The marker of the copy, or, when it has none, the release whose files it holds byte for byte (null when none). */
function vouchingMarker(skill: string, installed: SkillTree, marker: SkillMarker | null): SkillMarker | null {
  if (marker !== null) return marker;
  const known = HAND_COPY_RELEASES[skill] ?? [];
  return known.find((release) => treeSha256(subTree(installed, release.files!)) === release.sha256) ?? null;
}

export type PathKind = 'none' | 'link' | 'directory' | 'other';

export async function pathKind(path: string): Promise<PathKind> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) return 'link';
    return info.isDirectory() ? 'directory' : 'other';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'none';
    throw error;
  }
}

/**
 * The `paths` (relative to `dir`) that are a link, or lie under a link, or are another kind of file than a regular one.
 * `lstat` does not follow, so a link is seen as a link whatever it points to (D272). Sorted. A path that does not exist
 * is not one of them.
 */
async function linkedPaths(dir: string, paths: Iterable<string>): Promise<string[]> {
  const found: string[] = [];
  for (const path of paths) {
    const parts = path.split('/');
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const info = await lstat(join(dir, ...parts.slice(0, depth))).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
      });
      if (info === null) break;
      const isLast = depth === parts.length;
      if (info.isSymbolicLink() || (isLast && !info.isFile() && !info.isDirectory())) {
        found.push(path);
        break;
      }
    }
  }
  return found.sort();
}

type Comparison =
  | { kind: 'equal' }
  | { kind: 'pristine'; obsolete: string[] }
  | { kind: 'superset' }
  | { kind: 'incomplete'; missing: string[] }
  | { kind: 'edited'; modified: string[]; missing: string[] };
// 'edited': `modified` is every differing bundled file, or, for a pristine older copy, only the user's files the update would overwrite.

/**
 * When the marker vouches for the installed copy: the files it names (the whole folder for a marker without a path
 * list) hash to `marker.sha256`, so nobody edited one of them. Returns those files the bundle no longer holds; null when
 * the marker does not vouch. Files the marker does not name (a `.DS_Store`, the user's notes) are never part of it.
 */
function pristineObsolete(bundled: SkillTree, installed: SkillTree, marker: SkillMarker | null): string[] | null {
  if (marker === null) return null;
  const covered = marker.files === undefined ? installed : subTree(installed, marker.files);
  if (treeSha256(covered) !== marker.sha256) return null;
  return [...covered.keys()].filter((path) => !bundled.has(path));
}

/** How an installed tree relates to the bundled one; the first match decides, in the order the rules are written. */
function compare(bundled: SkillTree, installed: SkillTree, marker: SkillMarker | null): Comparison {
  const modified: string[] = [];
  const missing: string[] = [];
  for (const [path, bytes] of bundled) {
    const have = installed.get(path);
    if (have === undefined) missing.push(path);
    else if (!sameContent(have, bytes)) modified.push(path);
  }
  modified.sort();
  missing.sort();
  const allBundledEqual = modified.length === 0 && missing.length === 0;
  if (allBundledEqual && installed.size === bundled.size) return { kind: 'equal' };
  const obsolete = pristineObsolete(bundled, installed, marker);
  if (obsolete !== null) {
    // The marker vouches only for the files it names. A different file of the user's at a path the bundle now adds is
    // theirs, not an old bundled file: an update would overwrite it.
    const vouched = new Set(marker!.files ?? installed.keys());
    const theirs = modified.filter((path) => !vouched.has(path));
    if (theirs.length > 0) return { kind: 'edited', modified: theirs, missing };
    // Pristine, but nothing to write or delete: the files that are there already are the bundled ones.
    if (!(allBundledEqual && obsolete.length === 0)) return { kind: 'pristine', obsolete };
  }
  if (allBundledEqual) return { kind: 'superset' };
  if (modified.length === 0) return { kind: 'incomplete', missing };
  return { kind: 'edited', modified, missing };
}

function failure(verb: string, path: string, error: unknown): Error {
  return new Error(`cannot ${verb} ${path}: ${(error as NodeJS.ErrnoException).code ?? String(error)}`);
}

/** Removes the link entry (never its target) at each part of `dir/path` that is one, so the write that follows makes a real file. */
async function unlinkLinksOnPath(dir: string, path: string): Promise<void> {
  const parts = path.split('/');
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const part = join(dir, ...parts.slice(0, depth));
    const info = await lstat(part).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (info === null) return;
    if (info.isSymbolicLink()) {
      await unlink(part);
      return;
    }
  }
}

/** Writes `dir/path`. A link at the path or above it is replaced, never written through. */
export async function writeBytes(dir: string, path: string, bytes: Buffer | string): Promise<void> {
  const target = join(dir, path);
  try {
    await unlinkLinksOnPath(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  } catch (error) {
    throw failure('write', target, error);
  }
}

/** Removes a file and then each parent folder it leaves empty, up to but not including `stop`. */
export async function removeFile(path: string, stop: string): Promise<void> {
  try {
    await unlink(path);
    for (let parent = dirname(path); parent !== stop && parent.startsWith(stop); parent = dirname(parent)) {
      await rmdir(parent);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOTEMPTY' || code === 'EEXIST') return; // the folder still holds other files
    throw failure('remove', path, error);
  }
}

async function writeSkill(
  dir: string,
  bundled: SkillTree,
  paths: Iterable<string>,
  obsolete: Iterable<string>,
  marker: SkillMarker,
): Promise<void> {
  for (const path of [...paths].sort()) await writeBytes(dir, path, bundled.get(path)!);
  for (const path of [...obsolete].sort()) await removeFile(join(dir, path), dir);
  await writeBytes(dir, SKILL_MARKER_FILE, JSON.stringify(marker, null, 2) + '\n');
}

function result(target: Target, outcome: InstallOutcome, extra: Partial<InstallResult> = {}): InstallResult {
  return { skill: target.skill, agent: target.agent, dir: target.dir, outcome, modified: [], ...extra };
}

async function installTarget(
  target: Target,
  bundled: SkillTree,
  runDirs: ReadonlySet<string>,
  options: InstallOptions,
): Promise<InstallResult> {
  const marker: SkillMarker = { version: options.version, sha256: treeSha256(bundled), files: [...bundled.keys()].sort() };
  const apply = async (paths: Iterable<string>, obsolete: Iterable<string> = []): Promise<void> => {
    if (!options.dryRun) await writeSkill(target.dir, bundled, paths, obsolete, marker);
  };

  const kind = await pathKind(target.dir);
  if (kind === 'none') {
    await apply(bundled.keys());
    return result(target, 'installed');
  }
  if (kind === 'link') {
    const linkedTo = resolve(dirname(target.dir), await readlink(target.dir));
    if (linkedTo !== resolve(target.dir) && runDirs.has(linkedTo)) return result(target, 'unchanged');
    const through = await readSkillTree(target.dir);
    if (through !== null && compare(bundled, through, null).kind === 'equal') return result(target, 'unchanged');
    return result(target, 'skipped', { reason: 'linked' });
  }
  if (kind === 'other') return result(target, 'skipped', { reason: 'modified' });
  return updateInstalled(target, bundled, options, apply);
}

/** A skill folder that exists as a folder: left as it is, brought up to date or, for an edited one, left alone unless `force`. */
async function updateInstalled(
  target: Target,
  bundled: SkillTree,
  options: InstallOptions,
  apply: (paths: Iterable<string>, obsolete?: Iterable<string>) => Promise<void>,
): Promise<InstallResult> {
  const installed = (await readSkillTree(target.dir))!;
  // A file an install would write that is a link is never pristine and never written through: it counts as an edit (D272 part 4).
  const linked = await linkedPaths(target.dir, [...bundled.keys(), SKILL_MARKER_FILE]);
  const voucher = linked.length > 0 ? null : vouchingMarker(target.skill, installed, await readMarker(target.dir));
  const found = compare(bundled, installed, voucher);
  if (found.kind === 'equal' || found.kind === 'superset') return result(target, 'unchanged');
  if (found.kind === 'pristine') {
    const linkedObsolete = new Set(await linkedPaths(target.dir, found.obsolete));
    if (linkedObsolete.size === 0) {
      await apply(bundled.keys(), found.obsolete);
      return result(target, 'updated');
    }
    // a bundled file the update would remove lies under a link: the link is left alone, the rest is updated
    if (!options.force) return result(target, 'skipped', { reason: 'modified', modified: [...linkedObsolete].sort() });
    await apply(bundled.keys(), found.obsolete.filter((path) => !linkedObsolete.has(path)));
    return result(target, 'updated');
  }
  if (linked.length === 0 && found.kind === 'incomplete') {
    await apply(found.missing);
    return result(target, 'updated');
  }
  const modified = [...new Set([...linked, ...(found.kind === 'edited' ? found.modified : [])])].sort();
  if (!options.force) return result(target, 'skipped', { reason: 'modified', modified });
  await apply(bundled.keys());
  return result(target, 'updated');
}

/**
 * Copies each bundled skill into each agent folder under `options.root`. Never overwrites an edited file unless
 * `force`, never writes through a link, and writes nothing when `dryRun`. Sorted by skill, then `agents` before `claude`.
 */
export async function installSkills(bundle: Bundle, options: InstallOptions): Promise<InstallResult[]> {
  const targets = targetsFor(bundle, options.root, options.agents);
  const runDirs = new Set(targets.map((target) => resolve(target.dir)));
  const results: InstallResult[] = [];
  for (const target of targets) {
    const through = linkAbove(options.linked, relativeDir(target));
    if (through !== null) {
      results.push(result(target, 'skipped', { reason: 'folder-linked', through }));
      continue;
    }
    results.push(await installTarget(target, bundle.get(target.skill)!, runDirs, options));
  }
  return results;
}

/** Where each skill stands: `missing`, `current`, `outdated` (pristine older copy) or `modified`. A link is read through. */
export async function skillStatus(
  bundle: Bundle,
  options: { root: string; agents: readonly SkillAgent[]; linked?: ReadonlySet<string> },
): Promise<SkillStatus[]> {
  const statuses: SkillStatus[] = [];
  for (const target of targetsFor(bundle, options.root, options.agents)) {
    const through = linkAbove(options.linked, relativeDir(target));
    if (through !== null) {
      statuses.push({ ...target, state: 'linked', installedVersion: null, through });
      continue;
    }
    const installed = await readSkillTree(target.dir);
    if (installed === null) {
      const state = (await pathKind(target.dir)) === 'other' ? 'modified' : 'missing';
      statuses.push({ ...target, state, installedVersion: null });
      continue;
    }
    const bundled = bundle.get(target.skill)!;
    const linked = await linkedPaths(target.dir, [...bundled.keys(), SKILL_MARKER_FILE]);
    const marker = linked.length > 0 ? null : vouchingMarker(target.skill, installed, await readMarker(target.dir));
    const found = compare(bundled, installed, marker);
    const state: SkillState =
      found.kind === 'equal' || found.kind === 'superset' ? 'current' : found.kind === 'pristine' ? 'outdated' : 'modified';
    statuses.push({ ...target, state, installedVersion: marker?.version ?? null });
  }
  return statuses;
}

/** Absolute paths of `<root>/<agent dir>/<name>` that exist, for each OBSOLETE_SKILLS name the bundle does not hold. Deletes nothing. */
export async function obsoleteSkillDirs(
  bundle: Bundle,
  root: string,
  agents: readonly SkillAgent[],
  linked?: ReadonlySet<string>,
): Promise<string[]> {
  const found: string[] = [];
  for (const name of OBSOLETE_SKILLS.filter((skill) => !bundle.has(skill))) {
    for (const agent of SKILL_AGENTS.filter((candidate) => agents.includes(candidate))) {
      if (linkAbove(linked, `${AGENT_SKILL_DIRS[agent]}/${name}`) !== null) continue;
      const dir = join(root, AGENT_SKILL_DIRS[agent], name);
      if ((await pathKind(dir)) !== 'none') found.push(dir);
    }
  }
  return found;
}
