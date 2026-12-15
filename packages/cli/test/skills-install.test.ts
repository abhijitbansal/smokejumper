import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import {
  AGENT_SKILL_DIRS,
  SKILL_AGENTS,
  installSkills,
  obsoleteSkillDirs,
  skillStatus,
  type InstallOptions,
  type SkillAgent,
} from '../src/skills/install';
import { projectRoot } from '../src/skills/root';
import {
  SKILL_MARKER_FILE,
  bundledSkills,
  bundledSkillsDir,
  readMarker,
  readSkillTree,
  treeSha256,
  type SkillTree,
} from '../src/skills/tree';

// Fixture: a skill tree is a map from a path inside the skill folder to the file's bytes.
function tree(files: Record<string, string>): SkillTree {
  return new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
}

const NEW_FILES = { 'SKILL.md': '# s\n', 'references/a.md': 'a\n' };
const NEW = new Map([['smokejumper', tree(NEW_FILES)]]);
const OLD = new Map([
  ['smokejumper', tree({ 'SKILL.md': '# old\n', 'references/a.md': 'a\n', 'references/gone.md': 'g\n' })],
]);
// OLD without the one file a newer bundle dropped.
const OLD_MINUS_GONE = new Map([['smokejumper', tree({ 'SKILL.md': '# old\n', 'references/a.md': 'a\n' })]]);
// NEW plus one file a newer bundle adds.
const NEWER = new Map([['smokejumper', tree({ ...NEW_FILES, 'references/b.md': 'b\n' })]]);
// sha256 of the two-line listing `<sha256 of file>  <path>` (shasum -a 256), sorted by path.
const TREE_HASH = '027c33335d07dc3d659c904a16e40ab6245e5a974fa7a2450531a0551b957205';
// What install writes for NEW: the tree hash plus the bundled paths the hash covers.
const NEW_MARKER = { version: '0.2.0', sha256: TREE_HASH, files: ['SKILL.md', 'references/a.md'] };

// The skills/smokejumper/SKILL.md that the 0.1.0 README told users to copy by hand (git show v0.1.0:skills/smokejumper/SKILL.md).
const RELEASE_010 = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'skill-0.1.0', 'SKILL.md');

async function freshRoot(): Promise<string> {
  const root = join(await makeTempDir('sj-skills-'), 'my app é');
  await mkdir(root);
  return root;
}

function optionsFor(root: string, extra: Partial<InstallOptions> = {}): InstallOptions {
  return { root, agents: SKILL_AGENTS, force: false, dryRun: false, version: '0.2.0', ...extra };
}

function skillDir(root: string, agent: SkillAgent): string {
  return join(root, AGENT_SKILL_DIRS[agent], 'smokejumper');
}

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function text(path: string): Promise<string> {
  return readFile(path, 'utf8');
}

async function markerText(root: string, agent: SkillAgent): Promise<string> {
  return text(join(skillDir(root, agent), SKILL_MARKER_FILE));
}

describe('tree', () => {
  it('treeSha256 is the sha256 of the sha256sum listing sorted by path', () => {
    const reversed = tree({ 'references/a.md': 'a\n', 'SKILL.md': '# s\n' });

    expect(treeSha256(NEW.get('smokejumper')!)).toBe(TREE_HASH);
    expect(treeSha256(reversed)).toBe(TREE_HASH);
  });

  it('treeSha256 reads CRLF as LF', () => {
    expect(treeSha256(tree({ 'SKILL.md': '# s\r\n', 'references/a.md': 'a\r\n' }))).toBe(TREE_HASH);
  });

  it('readSkillTree returns null for a missing folder and leaves the marker file out', async () => {
    const root = await freshRoot();
    expect(await readSkillTree(join(root, 'nothing'))).toBeNull();

    await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));
    const installed = await readSkillTree(skillDir(root, 'claude'));

    expect([...installed!.keys()]).toEqual(['SKILL.md', 'references/a.md']);
  });

  it('readSkillTree follows a link to a file, and ends on a link back to a folder it is reading', async () => {
    const root = await freshRoot();
    const dir = join(root, 'skill');
    await write(join(dir, 'SKILL.md'), '# s\n');
    await write(join(root, 'shared.md'), 'shared\n');
    await symlink(join(root, 'shared.md'), join(dir, 'linked.md'));
    await symlink('.', join(dir, 'loop'), 'dir');
    await symlink('missing.md', join(dir, 'dangling.md'));

    const found = await readSkillTree(dir);

    expect([...found!].map(([path, bytes]) => [path, bytes.toString()])).toEqual([
      ['SKILL.md', '# s\n'],
      ['linked.md', 'shared\n'],
    ]);
  });

  it('readMarker returns null for a missing file, text that is not JSON, and an object without both strings', async () => {
    const root = await freshRoot();
    const dir = join(root, 'skill');
    await mkdir(dir);
    expect(await readMarker(dir)).toBeNull();

    await writeFile(join(dir, SKILL_MARKER_FILE), '{');
    expect(await readMarker(dir)).toBeNull();

    await writeFile(join(dir, SKILL_MARKER_FILE), JSON.stringify({ version: '0.1.0' }));
    expect(await readMarker(dir)).toBeNull();

    await writeFile(join(dir, SKILL_MARKER_FILE), JSON.stringify({ version: '0.1.0', sha256: 'x' }));
    expect(await readMarker(dir)).toEqual({ version: '0.1.0', sha256: 'x' });

    await writeFile(join(dir, SKILL_MARKER_FILE), JSON.stringify({ version: '0.1.0', sha256: 'x', files: ['b', 'a/c'] }));
    expect(await readMarker(dir)).toEqual({ version: '0.1.0', sha256: 'x', files: ['b', 'a/c'] });

    // A path list that is not a list of strings is no path list: the marker then vouches for the whole folder.
    await writeFile(join(dir, SKILL_MARKER_FILE), JSON.stringify({ version: '0.1.0', sha256: 'x', files: ['b', 1] }));
    expect(await readMarker(dir)).toEqual({ version: '0.1.0', sha256: 'x' });
  });

  it('bundledSkills takes each folder that holds SKILL.md and returns an empty map for a missing folder', async () => {
    const root = await freshRoot();
    await write(join(root, 'smokejumper', 'SKILL.md'), '# s\n');
    await write(join(root, 'notes', 'readme.md'), 'r\n');

    const found = await bundledSkills(root);

    expect([...found.keys()]).toEqual(['smokejumper']);
    expect([...found.get('smokejumper')!.keys()]).toEqual(['SKILL.md']);
    expect((await bundledSkills(join(root, 'absent'))).size).toBe(0);
  });

  it('bundledSkillsDir is the skills folder beside the package.json of the CLI', () => {
    expect(bundledSkillsDir()).toBe(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills'));
  });
});

describe('installSkills', () => {
  it('installSkills writes every file and the marker into both agent folders when nothing is there', async () => {
    const root = await freshRoot();

    const results = await installSkills(NEW, optionsFor(root));

    expect(results).toEqual([
      { skill: 'smokejumper', agent: 'agents', dir: skillDir(root, 'agents'), outcome: 'installed', modified: [] },
      { skill: 'smokejumper', agent: 'claude', dir: skillDir(root, 'claude'), outcome: 'installed', modified: [] },
    ]);
    for (const agent of SKILL_AGENTS) {
      expect(await text(join(skillDir(root, agent), 'SKILL.md'))).toBe('# s\n');
      expect(await text(join(skillDir(root, agent), 'references/a.md'))).toBe('a\n');
      expect(JSON.parse(await markerText(root, agent))).toEqual(NEW_MARKER);
    }
  });

  it('installSkills writes the marker as indented JSON with a final newline', async () => {
    const root = await freshRoot();
    await installSkills(NEW, optionsFor(root, { agents: ['agents'] }));

    expect(await markerText(root, 'agents')).toBe(JSON.stringify(NEW_MARKER, null, 2) + '\n');
  });

  it('installSkills leaves an identical copy and its marker untouched', async () => {
    const root = await freshRoot();
    await installSkills(NEW, optionsFor(root));
    for (const agent of SKILL_AGENTS) {
      await writeFile(join(skillDir(root, agent), SKILL_MARKER_FILE), '{"version":"0.1.0","sha256":"keep"}');
    }

    const results = await installSkills(NEW, optionsFor(root));

    expect(results.map((r) => r.outcome)).toEqual(['unchanged', 'unchanged']);
    for (const agent of SKILL_AGENTS) {
      expect(await markerText(root, agent)).toBe('{"version":"0.1.0","sha256":"keep"}');
    }
  });

  it('installSkills reads a CRLF copy as unchanged', async () => {
    const root = await freshRoot();
    await installSkills(NEW, optionsFor(root));
    for (const agent of SKILL_AGENTS) {
      await writeFile(join(skillDir(root, agent), 'SKILL.md'), '# s\r\n');
      await writeFile(join(skillDir(root, agent), 'references/a.md'), 'a\r\n');
    }

    const results = await installSkills(NEW, optionsFor(root));

    expect(results.map((r) => r.outcome)).toEqual(['unchanged', 'unchanged']);
    expect(await text(join(skillDir(root, 'claude'), 'SKILL.md'))).toBe('# s\r\n');
    expect(await text(join(skillDir(root, 'agents'), 'references/a.md'))).toBe('a\r\n');
  });

  it('installSkills updates a pristine older copy, deletes the file the bundle dropped and bumps the marker', async () => {
    const root = await freshRoot();
    await installSkills(OLD, optionsFor(root, { version: '0.1.0' }));

    const results = await installSkills(NEW, optionsFor(root));

    expect(results.map((r) => r.outcome)).toEqual(['updated', 'updated']);
    for (const agent of SKILL_AGENTS) {
      expect(existsSync(join(skillDir(root, agent), 'references/gone.md'))).toBe(false);
      expect(await text(join(skillDir(root, agent), 'SKILL.md'))).toBe('# s\n');
      expect(JSON.parse(await markerText(root, agent))).toEqual(NEW_MARKER);
    }
  });

  it('installSkills removes a folder left empty when an update deletes the last file in it', async () => {
    const root = await freshRoot();
    const older = new Map([['smokejumper', tree({ ...NEW_FILES, 'extra/deep/b.md': 'b\n' })]]);
    await installSkills(older, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));

    await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect((await readdir(skillDir(root, 'claude'))).sort()).toEqual(['.smokejumper-skill.json', 'SKILL.md', 'references']);
  });

  it('installSkills skips a copy with an edited file, lists it, and writes nothing', async () => {
    const root = await freshRoot();
    await installSkills(OLD, optionsFor(root, { version: '0.1.0' }));
    await writeFile(join(skillDir(root, 'claude'), 'SKILL.md'), '# mine\n');

    const results = await installSkills(NEW, optionsFor(root));

    expect(results[0]).toMatchObject({ agent: 'agents', outcome: 'updated' });
    expect(results[1]).toMatchObject({ agent: 'claude', outcome: 'skipped', reason: 'modified', modified: ['SKILL.md'] });
    expect(await text(join(skillDir(root, 'claude'), 'SKILL.md'))).toBe('# mine\n');
    expect(existsSync(join(skillDir(root, 'claude'), 'references/gone.md'))).toBe(true);
    expect(JSON.parse(await markerText(root, 'claude')).version).toBe('0.1.0');
  });

  it('installSkills skips a hand copy with no marker that differs', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'SKILL.md'), '# old\n');
    await write(join(dir, 'references/a.md'), 'a\n');
    await write(join(dir, 'references/gone.md'), 'g\n');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'skipped', reason: 'modified', modified: ['SKILL.md'] });
    expect(await text(join(dir, 'SKILL.md'))).toBe('# old\n');
    expect(existsSync(join(dir, SKILL_MARKER_FILE))).toBe(false);
  });

  it('installSkills updates an unmarked hand copy of the 0.1.0 skill and never calls it modified', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'SKILL.md'), await text(RELEASE_010));
    await write(join(dir, 'notes.md'), 'mine\n');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'updated', modified: [] });
    expect(await text(join(dir, 'SKILL.md'))).toBe('# s\n');
    expect(await text(join(dir, 'references/a.md'))).toBe('a\n');
    expect(await text(join(dir, 'notes.md'))).toBe('mine\n');
    expect(JSON.parse(await markerText(root, 'claude'))).toEqual(NEW_MARKER);
  });

  it('installSkills still skips a hand copy of 0.1.0 whose SKILL.md was edited by one character', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    const edited = (await text(RELEASE_010)) + ' ';
    await write(join(dir, 'SKILL.md'), edited);

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'skipped', reason: 'modified', modified: ['SKILL.md'] });
    expect(await text(join(dir, 'SKILL.md'))).toBe(edited);
  });

  it('installSkills never calls a 0.1.0 hand copy pristine when its SKILL.md is a link, and never writes through the link (D272 part 4)', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    const outside = join(await makeTempDir('sj-outside-'), 'clone', 'SKILL.md');
    await write(outside, await text(RELEASE_010));
    await mkdir(dir, { recursive: true });
    await symlink(outside, join(dir, 'SKILL.md'), 'file');

    const plain = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(plain[0]).toMatchObject({ outcome: 'skipped', reason: 'modified', modified: ['SKILL.md'] });
    expect(await text(outside)).toBe(await text(RELEASE_010));
    expect((await lstat(join(dir, 'SKILL.md'))).isSymbolicLink()).toBe(true);
    expect(existsSync(join(dir, SKILL_MARKER_FILE))).toBe(false);
    expect(existsSync(join(dir, 'references'))).toBe(false);

    const forced = await installSkills(NEW, optionsFor(root, { agents: ['claude'], force: true }));

    expect(forced[0]).toMatchObject({ outcome: 'updated' });
    // the link itself is now a regular file with the new bytes; its old target was never written
    expect((await lstat(join(dir, 'SKILL.md'))).isSymbolicLink()).toBe(false);
    expect(await text(join(dir, 'SKILL.md'))).toBe('# s\n');
    expect(await text(outside)).toBe(await text(RELEASE_010));
    expect(JSON.parse(await markerText(root, 'claude'))).toEqual(NEW_MARKER);
  });

  it('installSkills with force replaces a link to a folder inside a marked copy and writes nothing into the folder it pointed to', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    await installSkills(OLD_MINUS_GONE, optionsFor(root, { agents: ['claude'], version: '0.1.5' }));
    const outsideDir = join(await makeTempDir('sj-outside-'), 'refs');
    await write(join(outsideDir, 'a.md'), 'a\n');
    await rm(join(dir, 'references'), { recursive: true });
    await symlink(outsideDir, join(dir, 'references'), 'dir');

    const plain = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));
    expect(plain[0]).toMatchObject({ outcome: 'skipped', reason: 'modified', modified: ['SKILL.md', 'references/a.md'] });
    expect(await text(join(outsideDir, 'a.md'))).toBe('a\n');
    expect(await text(join(dir, 'SKILL.md'))).toBe('# old\n');

    await installSkills(NEW, optionsFor(root, { agents: ['claude'], force: true }));
    expect(await text(join(outsideDir, 'a.md'))).toBe('a\n');
    expect(await readdir(outsideDir)).toEqual(['a.md']);
    expect((await lstat(join(dir, 'references'))).isSymbolicLink()).toBe(false);
    expect(await text(join(dir, 'references/a.md'))).toBe('a\n');
    expect(await text(join(dir, 'SKILL.md'))).toBe('# s\n');
  });

  it('installSkills never deletes through a link when an update drops a file that lies under one', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    const before = new Map([['smokejumper', tree({ 'SKILL.md': '# old\n', 'extra/gone.md': 'g\n' })]]);
    const after = new Map([['smokejumper', tree({ 'SKILL.md': '# s\n' })]]);
    await installSkills(before, optionsFor(root, { agents: ['claude'], version: '0.1.5' }));
    const outsideDir = join(await makeTempDir('sj-outside-'), 'extra');
    await write(join(outsideDir, 'gone.md'), 'g\n');
    await rm(join(dir, 'extra'), { recursive: true });
    await symlink(outsideDir, join(dir, 'extra'), 'dir');

    const plain = await installSkills(after, optionsFor(root, { agents: ['claude'] }));
    expect(plain[0]).toMatchObject({ outcome: 'skipped', reason: 'modified', modified: ['extra/gone.md'] });
    expect(await text(join(dir, 'SKILL.md'))).toBe('# old\n');

    const forced = await installSkills(after, optionsFor(root, { agents: ['claude'], force: true }));
    expect(forced[0]).toMatchObject({ outcome: 'updated' });
    expect(await text(join(dir, 'SKILL.md'))).toBe('# s\n');
    expect(await text(join(outsideDir, 'gone.md'))).toBe('g\n');
  });

  it('skillStatus calls a copy whose bundled file is a link modified, whatever the link holds', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    const outside = join(await makeTempDir('sj-outside-'), 'SKILL.md');
    await write(outside, await text(RELEASE_010));
    await mkdir(dir, { recursive: true });
    await symlink(outside, join(dir, 'SKILL.md'), 'file');

    const statuses = await skillStatus(NEW, { root, agents: ['claude'] });

    expect(statuses.map((s) => [s.state, s.installedVersion])).toEqual([['modified', null]]);
  });

  it('installSkills adds the missing files to a copy with no marker whose files are all identical', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'SKILL.md'), '# s\n');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'updated', modified: [] });
    expect(await text(join(dir, 'references/a.md'))).toBe('a\n');
    expect(JSON.parse(await markerText(root, 'claude'))).toEqual(NEW_MARKER);
  });

  it('installSkills with force replaces an edited file, keeps the user\'s own file and writes the marker', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'SKILL.md'), '# mine\n');
    await write(join(dir, 'notes.md'), 'mine\n');

    const forced = await installSkills(NEW, optionsFor(root, { agents: ['claude'], force: true }));

    expect(forced[0]).toMatchObject({ outcome: 'updated' });
    expect(await text(join(dir, 'SKILL.md'))).toBe('# s\n');
    expect(await text(join(dir, 'notes.md'))).toBe('mine\n');
    expect(JSON.parse(await markerText(root, 'claude')).version).toBe('0.2.0');

    const again = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(again[0]).toMatchObject({ outcome: 'unchanged' });
    expect(await text(join(dir, 'notes.md'))).toBe('mine\n');
  });

  it('installSkills updates an older copy that holds files of the user\'s own, and leaves those files alone', async () => {
    const root = await freshRoot();
    await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'notes.md'), 'mine\n');
    await write(join(dir, '.DS_Store'), 'finder\n');
    await write(join(dir, 'references/my-notes.md'), 'also mine\n');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'updated', modified: [] });
    expect(await text(join(dir, 'SKILL.md'))).toBe('# s\n');
    expect(existsSync(join(dir, 'references/gone.md'))).toBe(false);
    expect(await text(join(dir, 'notes.md'))).toBe('mine\n');
    expect(await text(join(dir, '.DS_Store'))).toBe('finder\n');
    expect(await text(join(dir, 'references/my-notes.md'))).toBe('also mine\n');
    expect(JSON.parse(await markerText(root, 'claude'))).toEqual(NEW_MARKER);
  });

  it('installSkills still skips an older copy whose bundled file was edited, even beside a file of the user\'s own', async () => {
    const root = await freshRoot();
    await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'notes.md'), 'mine\n');
    await writeFile(join(dir, 'SKILL.md'), '# mine\n');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'skipped', reason: 'modified', modified: ['SKILL.md'] });
    expect(await text(join(dir, 'SKILL.md'))).toBe('# mine\n');
    expect(await text(join(dir, 'notes.md'))).toBe('mine\n');
  });

  it('installSkills skips an older copy when the user keeps a different file where the new bundle adds one, and writes nothing', async () => {
    const root = await freshRoot();
    await installSkills(OLD_MINUS_GONE, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'references/b.md'), 'mine\n');
    const markerBefore = await markerText(root, 'claude');

    const results = await installSkills(NEWER, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'skipped', reason: 'modified', modified: ['references/b.md'] });
    expect(await text(join(dir, 'references/b.md'))).toBe('mine\n');
    expect(await text(join(dir, 'SKILL.md'))).toBe('# old\n');
    expect(await markerText(root, 'claude')).toBe(markerBefore);
  });

  it('installSkills with force replaces the user\'s file where the new bundle adds one', async () => {
    const root = await freshRoot();
    await installSkills(OLD_MINUS_GONE, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'references/b.md'), 'mine\n');

    const results = await installSkills(NEWER, optionsFor(root, { agents: ['claude'], force: true }));

    expect(results[0]).toMatchObject({ outcome: 'updated' });
    expect(await text(join(dir, 'references/b.md'))).toBe('b\n');
    expect(await text(join(dir, 'SKILL.md'))).toBe('# s\n');
  });

  it('installSkills updates an older copy when the user already holds the exact file the new bundle adds', async () => {
    const root = await freshRoot();
    await installSkills(OLD_MINUS_GONE, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
    const dir = skillDir(root, 'claude');
    await write(join(dir, 'references/b.md'), 'b\r\n');

    const results = await installSkills(NEWER, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'updated', modified: [] });
    expect(await text(join(dir, 'SKILL.md'))).toBe('# s\n');
  });

  it('installSkills leaves a current copy with a file of the user\'s own as unchanged and keeps its marker', async () => {
    const root = await freshRoot();
    await installSkills(NEW, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
    const dir = skillDir(root, 'claude');
    await write(join(dir, '.DS_Store'), 'finder\n');
    const before = await markerText(root, 'claude');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'unchanged' });
    expect(await markerText(root, 'claude')).toBe(before);
  });

  it('installSkills treats a marker without a path list as vouching for the whole folder', async () => {
    const root = await freshRoot();
    const dir = skillDir(root, 'claude');
    for (const [path, bytes] of OLD.get('smokejumper')!) await write(join(dir, path), bytes.toString());
    const legacy = { version: '0.1.0', sha256: treeSha256(OLD.get('smokejumper')!) };
    await write(join(dir, SKILL_MARKER_FILE), JSON.stringify(legacy));

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'updated' });
    expect(existsSync(join(dir, 'references/gone.md'))).toBe(false);
    expect(JSON.parse(await markerText(root, 'claude'))).toEqual(NEW_MARKER);

    // The same legacy marker no longer vouches once a file is added: the whole folder is hashed.
    const other = await freshRoot();
    const otherDir = skillDir(other, 'claude');
    for (const [path, bytes] of OLD.get('smokejumper')!) await write(join(otherDir, path), bytes.toString());
    await write(join(otherDir, SKILL_MARKER_FILE), JSON.stringify(legacy));
    await write(join(otherDir, 'notes.md'), 'mine\n');

    const skipped = await installSkills(NEW, optionsFor(other, { agents: ['claude'] }));

    expect(skipped[0]).toMatchObject({ outcome: 'skipped', reason: 'modified', modified: ['SKILL.md'] });
  });

  it('installSkills never writes through a linked skill folder, even with force', async () => {
    const root = await freshRoot();
    const outside = join(await makeTempDir('sj-outside-'), 'skill');
    await write(join(outside, 'SKILL.md'), '# other\n');
    await mkdir(join(root, '.claude/skills'), { recursive: true });
    await symlink(outside, skillDir(root, 'claude'), 'dir');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'], force: true }));

    expect(results[0]).toMatchObject({ outcome: 'skipped', reason: 'linked' });
    expect(await text(join(outside, 'SKILL.md'))).toBe('# other\n');
    expect(existsSync(join(outside, SKILL_MARKER_FILE))).toBe(false);
    expect(existsSync(join(outside, 'references'))).toBe(false);
  });

  it('installSkills skips a dangling link as linked and a plain file at the folder path as modified, even with force', async () => {
    const root = await freshRoot();
    await mkdir(join(root, '.claude/skills'), { recursive: true });
    await mkdir(join(root, '.agents/skills'), { recursive: true });
    await symlink(join(root, 'nowhere'), skillDir(root, 'claude'), 'dir');
    await writeFile(skillDir(root, 'agents'), 'a file, not a folder\n');

    const results = await installSkills(NEW, optionsFor(root, { force: true }));

    expect(results.map((r) => [r.agent, r.outcome, r.reason])).toEqual([
      ['agents', 'skipped', 'modified'],
      ['claude', 'skipped', 'linked'],
    ]);
    expect(await text(skillDir(root, 'agents'))).toBe('a file, not a folder\n');
    expect(existsSync(join(root, 'nowhere'))).toBe(false);
  });

  it('installSkills reports a link whose folder already holds the bundled content as unchanged', async () => {
    const root = await freshRoot();
    const outside = join(await makeTempDir('sj-outside-'), 'skill');
    await write(join(outside, 'SKILL.md'), '# s\n');
    await write(join(outside, 'references/a.md'), 'a\n');
    await mkdir(join(root, '.claude/skills'), { recursive: true });
    await symlink(outside, skillDir(root, 'claude'), 'dir');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'unchanged' });
    expect(existsSync(join(outside, SKILL_MARKER_FILE))).toBe(false);
  });

  it('installSkills reports a link to the agents copy as unchanged', async () => {
    const live = await freshRoot();
    const dry = await freshRoot();
    for (const root of [live, dry]) {
      await mkdir(join(root, '.claude/skills'), { recursive: true });
      await symlink('../../.agents/skills/smokejumper', skillDir(root, 'claude'), 'dir');
    }

    const liveResults = await installSkills(NEW, optionsFor(live));
    const dryResults = await installSkills(NEW, optionsFor(dry, { dryRun: true }));

    expect(liveResults.map((r) => r.outcome)).toEqual(['installed', 'unchanged']);
    expect(await text(join(skillDir(live, 'claude'), 'SKILL.md'))).toBe('# s\n');
    expect(dryResults.map((r) => r.outcome)).toEqual(['installed', 'unchanged']);
    expect(existsSync(join(dry, '.agents'))).toBe(false);
  });

  it('installSkills with dryRun reports the outcome and creates nothing', async () => {
    const root = await freshRoot();

    const results = await installSkills(NEW, optionsFor(root, { dryRun: true }));

    expect(results.map((r) => r.outcome)).toEqual(['installed', 'installed']);
    expect(await readdir(root)).toEqual([]);
  });

  it('installSkills with dryRun on a pristine older copy reports updated and leaves the files as they were', async () => {
    const root = await freshRoot();
    await installSkills(OLD, optionsFor(root, { version: '0.1.0' }));

    const results = await installSkills(NEW, optionsFor(root, { dryRun: true }));

    expect(results.map((r) => r.outcome)).toEqual(['updated', 'updated']);
    expect(await text(join(skillDir(root, 'claude'), 'SKILL.md'))).toBe('# old\n');
    expect(existsSync(join(skillDir(root, 'claude'), 'references/gone.md'))).toBe(true);
    expect(JSON.parse(await markerText(root, 'claude')).version).toBe('0.1.0');
  });

  it('installSkills treats a marker that is not JSON as no marker', async () => {
    const root = await freshRoot();
    await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
    await writeFile(join(skillDir(root, 'claude'), SKILL_MARKER_FILE), '{');

    const results = await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));

    expect(results[0]).toMatchObject({ outcome: 'skipped', reason: 'modified' });
  });

  it('installSkills sorts results by skill name, then agents before claude, whatever order it is given', async () => {
    const root = await freshRoot();
    const bundle = new Map([
      ['zeta', tree({ 'SKILL.md': 'z\n' })],
      ['alpha', tree({ 'SKILL.md': 'a\n' })],
    ]);

    const results = await installSkills(bundle, optionsFor(root, { agents: ['claude', 'agents'] }));

    expect(results.map((r) => `${r.skill}/${r.agent}`)).toEqual([
      'alpha/agents',
      'alpha/claude',
      'zeta/agents',
      'zeta/claude',
    ]);
  });

  it('installSkills wraps a write failure with the path and the errno code', async () => {
    const root = await freshRoot();
    // A file where the skills folder should go makes the write fail with ENOTDIR.
    await write(join(root, '.claude'), 'not a folder\n');

    await expect(installSkills(NEW, optionsFor(root, { agents: ['claude'] }))).rejects.toThrow(
      /^cannot write .*SKILL\.md: ENOTDIR$/,
    );
  });
});

describe('skillStatus', () => {
  const statusRows: {
    name: string;
    prepare: (root: string) => Promise<void>;
    bundle: ReadonlyMap<string, SkillTree>;
    state: string;
    installedVersion: string | null;
  }[] = [
    {
      name: 'nothing installed',
      prepare: async () => {},
      bundle: NEW,
      state: 'missing',
      installedVersion: null,
    },
    {
      name: 'the bundled copy installed',
      prepare: async (root) => {
        await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));
      },
      bundle: NEW,
      state: 'current',
      installedVersion: '0.2.0',
    },
    {
      name: 'a pristine older copy',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
      },
      bundle: NEW,
      state: 'outdated',
      installedVersion: '0.1.0',
    },
    {
      name: 'an edited copy',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
        await writeFile(join(skillDir(root, 'claude'), 'SKILL.md'), '# mine\n');
      },
      bundle: NEW,
      state: 'modified',
      installedVersion: '0.1.0',
    },
    {
      name: 'an unmarked hand copy of the 0.1.0 skill',
      prepare: async (root) => {
        await write(join(skillDir(root, 'claude'), 'SKILL.md'), await text(RELEASE_010));
      },
      bundle: NEW,
      state: 'outdated',
      installedVersion: '0.1.0',
    },
    {
      name: 'a hand copy that differs',
      prepare: async (root) => {
        await write(join(skillDir(root, 'claude'), 'SKILL.md'), '# old\n');
        await write(join(skillDir(root, 'claude'), 'references/a.md'), 'a\n');
      },
      bundle: NEW,
      state: 'modified',
      installedVersion: null,
    },
    {
      name: 'a CRLF copy of the bundled files',
      prepare: async (root) => {
        await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));
        await writeFile(join(skillDir(root, 'claude'), 'SKILL.md'), '# s\r\n');
        await writeFile(join(skillDir(root, 'claude'), 'references/a.md'), 'a\r\n');
      },
      bundle: NEW,
      state: 'current',
      installedVersion: '0.2.0',
    },
    {
      name: 'the bundled copy plus the user\'s own file',
      prepare: async (root) => {
        await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));
        await write(join(skillDir(root, 'claude'), 'notes.md'), 'mine\n');
      },
      bundle: NEW,
      state: 'current',
      installedVersion: '0.2.0',
    },
    {
      name: 'a pristine older copy plus the user\'s own file',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
        await write(join(skillDir(root, 'claude'), '.DS_Store'), 'finder\n');
      },
      bundle: NEW,
      state: 'outdated',
      installedVersion: '0.1.0',
    },
    {
      name: 'a pristine older copy plus a different user file where the bundle adds one',
      prepare: async (root) => {
        await installSkills(OLD_MINUS_GONE, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
        await write(join(skillDir(root, 'claude'), 'references/b.md'), 'mine\n');
      },
      bundle: NEWER,
      state: 'modified',
      installedVersion: '0.1.0',
    },
    {
      name: 'an edited older copy plus the user\'s own file',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
        await write(join(skillDir(root, 'claude'), '.DS_Store'), 'finder\n');
        await writeFile(join(skillDir(root, 'claude'), 'SKILL.md'), '# mine\n');
      },
      bundle: NEW,
      state: 'modified',
      installedVersion: '0.1.0',
    },
    {
      name: 'a pristine copy against a bundle that only drops a file',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
      },
      bundle: OLD_MINUS_GONE,
      state: 'outdated',
      installedVersion: '0.1.0',
    },
    {
      name: 'a copy that lacks a bundled file',
      prepare: async (root) => {
        await write(join(skillDir(root, 'claude'), 'SKILL.md'), '# s\n');
      },
      bundle: NEW,
      state: 'modified',
      installedVersion: null,
    },
  ];

  it.each(statusRows)('skillStatus is $state for $name', async ({ prepare, bundle, state, installedVersion }) => {
    const root = await freshRoot();
    await prepare(root);

    const statuses = await skillStatus(bundle, { root, agents: ['claude'] });

    expect(statuses).toEqual([
      { skill: 'smokejumper', agent: 'claude', dir: skillDir(root, 'claude'), state, installedVersion },
    ]);
  });

  it('skillStatus calls a dangling link missing and a plain file at the folder path modified', async () => {
    const root = await freshRoot();
    await mkdir(join(root, '.claude/skills'), { recursive: true });
    await mkdir(join(root, '.agents/skills'), { recursive: true });
    await symlink(join(root, 'nowhere'), skillDir(root, 'claude'), 'dir');
    await writeFile(skillDir(root, 'agents'), 'a file, not a folder\n');

    const statuses = await skillStatus(NEW, { root, agents: SKILL_AGENTS });

    expect(statuses.map((s) => [s.agent, s.state, s.installedVersion])).toEqual([
      ['agents', 'modified', null],
      ['claude', 'missing', null],
    ]);
  });

  it('skillStatus reads through a link and reports agents before claude', async () => {
    const root = await freshRoot();
    await installSkills(NEW, optionsFor(root, { agents: ['agents'] }));
    await mkdir(join(root, '.claude/skills'), { recursive: true });
    await symlink('../../.agents/skills/smokejumper', skillDir(root, 'claude'), 'dir');

    const statuses = await skillStatus(NEW, { root, agents: ['claude', 'agents'] });

    expect(statuses.map((s) => [s.agent, s.state, s.installedVersion])).toEqual([
      ['agents', 'current', '0.2.0'],
      ['claude', 'current', '0.2.0'],
    ]);
  });
});

describe('obsoleteSkillDirs', () => {
  it('obsoleteSkillDirs lists the smokejumper-review folders that exist and deletes nothing', async () => {
    const root = await freshRoot();
    const old = join(root, '.claude/skills/smokejumper-review');
    await write(join(old, 'SKILL.md'), '# old review\n');

    const found = await obsoleteSkillDirs(NEW, root, SKILL_AGENTS);

    expect(found).toEqual([old]);
    expect(await text(join(old, 'SKILL.md'))).toBe('# old review\n');

    const holding = new Map([...NEW, ['smokejumper-review', tree({ 'SKILL.md': 'r\n' })]]);
    expect(await obsoleteSkillDirs(holding, root, SKILL_AGENTS)).toEqual([]);
  });
});

describe('projectRoot', () => {
  it('projectRoot is the nearest folder with a .git entry, else the folder itself', async () => {
    const withDir = await freshRoot();
    await mkdir(join(withDir, '.git'));
    await mkdir(join(withDir, 'apps/web'), { recursive: true });
    expect(await projectRoot(join(withDir, 'apps/web'))).toBe(withDir);

    const withFile = await freshRoot();
    await writeFile(join(withFile, '.git'), 'gitdir: /elsewhere\n');
    await mkdir(join(withFile, 'apps/web'), { recursive: true });
    expect(await projectRoot(join(withFile, 'apps/web'))).toBe(withFile);

    const none = await freshRoot();
    await mkdir(join(none, 'apps/web'), { recursive: true });
    expect(await projectRoot(join(none, 'apps/web'))).toBe(join(none, 'apps/web'));
  });

  it('projectRoot prefers the nearest .git when a parent folder has one too', async () => {
    const outer = await freshRoot();
    await mkdir(join(outer, '.git'));
    await mkdir(join(outer, 'inner/.git'), { recursive: true });
    await mkdir(join(outer, 'inner/src'));

    expect(await projectRoot(join(outer, 'inner/src'))).toBe(join(outer, 'inner'));
  });
});
