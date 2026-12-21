import { cp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { installSkills, skillStatus } from '../src/skills/install';
import { SKILL_MARKER_FILE, readSkillTree } from '../src/skills/tree';
import { NEW, NEW_MARKER, freshRoot, markerText, optionsFor, releaseDir, skillDir, text, write } from './skills-install-shared';

const changelog = await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const versions = [...changelog.matchAll(/^## (\d+\.\d+\.\d+)$/gm)].map((match) => match[1]!);
/** Every release before the one being built. A user can hold any of them, without a marker, from `npx skills add`. */
const earlier = versions.slice(1);

/** A copy as `npx skills add` leaves it: the files of the release and no marker. */
async function copyWithoutMarker(version: string): Promise<{ root: string; dir: string }> {
  const root = await freshRoot();
  const dir = skillDir(root, 'claude');
  await cp(releaseDir(version), dir, { recursive: true });
  return { root, dir };
}
const claude = { agents: ['claude'] as const, version: '9.0.0' };

describe('a copy of an earlier release that npx skills add made (no marker)', () => {
  it('knows the releases before this one from the changelog', () => {
    expect(earlier).toEqual(expect.arrayContaining(['0.1.0', '0.2.0', '0.3.0']));
  });

  // A release that nobody added here would be called "modified" and never updated, as 0.2.0 and 0.3.0 were in 0.3.0.
  // A failure for a new version: put its skill into test/fixtures/skill-<version> and its entry into src/skills/releases.ts
  // (docs/releasing.md, step 3).
  it.each(earlier)('is outdated and gets updated when nobody edited it: %s', async (version) => {
    const { root, dir } = await copyWithoutMarker(version);

    const [status] = await skillStatus(NEW, optionsFor(root, claude));
    expect(status).toMatchObject({ state: 'outdated', installedVersion: version });

    const [result] = await installSkills(NEW, optionsFor(root, claude));
    expect(result).toMatchObject({ outcome: 'updated', modified: [] });
    // every file of the old release is gone or new, and the copy has a marker from now on
    expect([...(await readSkillTree(dir))!].map(([path, bytes]) => [path, bytes.toString()])).toEqual([
      ['SKILL.md', '# s\n'],
      ['references/a.md', 'a\n'],
    ]);
    expect(JSON.parse(await markerText(root, 'claude'))).toEqual({ ...NEW_MARKER, version: '9.0.0' });
  });

  it.each(['0.2.0', '0.3.0'])('is the user\'s once one reference file was edited: %s', async (version) => {
    const { root, dir } = await copyWithoutMarker(version);
    const path = join(dir, 'references/review.md');
    const edited = `${await text(path)}\nOur own rule.\n`;
    await write(path, edited);
    const before = await readSkillTree(dir);

    const [status] = await skillStatus(NEW, optionsFor(root, claude));
    expect(status).toMatchObject({ state: 'modified', installedVersion: null });

    const [result] = await installSkills(NEW, optionsFor(root, claude));
    expect(result).toMatchObject({ outcome: 'skipped', reason: 'modified' });
    expect(await readSkillTree(dir)).toEqual(before);
    await expect(text(join(dir, SKILL_MARKER_FILE))).rejects.toThrow('ENOENT');
  });

  it('keeps a note of the user beside the old files', async () => {
    const { root, dir } = await copyWithoutMarker('0.3.0');
    await write(join(dir, 'notes.md'), 'mine\n');

    const [result] = await installSkills(NEW, optionsFor(root, claude));

    expect(result).toMatchObject({ outcome: 'updated', modified: [] });
    expect(await text(join(dir, 'notes.md'))).toBe('mine\n');
  });
});
