import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir } from '../../../test/helpers/tmp';
import { AGENT_SKILL_DIRS, SKILL_AGENTS, type InstallOptions, type SkillAgent } from '../src/skills/install';
import { SKILL_MARKER_FILE, type SkillTree } from '../src/skills/tree';

// Fixture: a skill tree is a map from a path inside the skill folder to the file's bytes.
export function tree(files: Record<string, string>): SkillTree {
  return new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
}

export const NEW_FILES = { 'SKILL.md': '# s\n', 'references/a.md': 'a\n' };

export const NEW = new Map([['smokejumper', tree(NEW_FILES)]]);

export const OLD = new Map([
  ['smokejumper', tree({ 'SKILL.md': '# old\n', 'references/a.md': 'a\n', 'references/gone.md': 'g\n' })],
]);

// OLD without the one file a newer bundle dropped.
export const OLD_MINUS_GONE = new Map([['smokejumper', tree({ 'SKILL.md': '# old\n', 'references/a.md': 'a\n' })]]);

// NEW plus one file a newer bundle adds.
export const NEWER = new Map([['smokejumper', tree({ ...NEW_FILES, 'references/b.md': 'b\n' })]]);

// sha256 of the two-line listing `<sha256 of file>  <path>` (shasum -a 256), sorted by path.
export const TREE_HASH = '027c33335d07dc3d659c904a16e40ab6245e5a974fa7a2450531a0551b957205';

// What install writes for NEW: the tree hash plus the bundled paths the hash covers.
export const NEW_MARKER = { version: '0.2.0', sha256: TREE_HASH, files: ['SKILL.md', 'references/a.md'] };

// The skills/smokejumper/SKILL.md that the 0.1.0 README told users to copy by hand (git show v0.1.0:skills/smokejumper/SKILL.md).
export const RELEASE_010 = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'skill-0.1.0', 'SKILL.md');

/** The folder that holds `skills/smokejumper` of a release, as `git archive v<version>` gives it. */
export function releaseDir(version: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'fixtures', `skill-${version}`);
}

export async function freshRoot(): Promise<string> {
  const root = join(await makeTempDir('sj-skills-'), 'my app é');
  await mkdir(root);
  return root;
}

export function optionsFor(root: string, extra: Partial<InstallOptions> = {}): InstallOptions {
  return { root, agents: SKILL_AGENTS, force: false, dryRun: false, version: '0.2.0', ...extra };
}

export function skillDir(root: string, agent: SkillAgent): string {
  return join(root, AGENT_SKILL_DIRS[agent], 'smokejumper');
}

export async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

export async function text(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

export async function markerText(root: string, agent: SkillAgent): Promise<string> {
  return text(join(skillDir(root, agent), SKILL_MARKER_FILE));
}
