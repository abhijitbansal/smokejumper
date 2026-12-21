import { describe, expect, it } from 'vitest';
import { makeTempDir } from './helpers/tmp';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { applyBump, bumpOf, largestBump, releaseVersion } from './helpers/release-version';

describe('the version the next release gives the package', () => {
  it.each([
    ["---\n'smokejumper': minor\n---\n\n- a note\n", 'minor'],
    ['---\n"smokejumper": patch\n---\nx', 'patch'],
    ['---\nsmokejumper: major\n---\nx', 'major'],
    ["---\n'other': minor\n---\nx", null],
    ['no frontmatter at all', null],
    // a changeset saved with Windows line endings is still a changeset (final review skill-site F32)
    ["---\r\n'smokejumper': minor\r\n---\r\n\r\n- a note\r\n", 'minor'],
    ['---\r\nsmokejumper: patch\r\n---\r\nx', 'patch'],
  ])('reads the bump of %j', (text, expected) => {
    expect(bumpOf(text)).toBe(expected);
  });

  it('takes the largest bump of several changesets', () => {
    expect(largestBump(['patch', null, 'minor', 'patch'])).toBe('minor');
    expect(largestBump([null, null])).toBeNull();
  });

  it.each([
    ['0.2.0', 'minor', '0.3.0'],
    ['0.2.4', 'minor', '0.3.0'],
    ['0.2.4', 'patch', '0.2.5'],
    ['0.2.4', 'major', '1.0.0'],
    ['0.2.4', null, '0.2.4'],
  ] as const)('%s with a %s bump is %s', (version, bump, expected) => {
    expect(applyBump(version, bump)).toBe(expected);
  });

  it('applies the pending changesets of a repository to the version of the package, and none when there are none', async () => {
    const root = await makeTempDir('sj-release-version-');
    await mkdir(join(root, 'packages', 'cli'), { recursive: true });
    await mkdir(join(root, '.changeset'));
    await writeFile(join(root, 'packages', 'cli', 'package.json'), JSON.stringify({ version: '0.2.0' }));
    await writeFile(join(root, '.changeset', 'README.md'), '---\n\'smokejumper\': major\n---\nnot a changeset');
    expect(releaseVersion(root)).toBe('0.2.0');
    await writeFile(join(root, '.changeset', 'a.md'), "---\n'smokejumper': minor\n---\n- x\n");
    expect(releaseVersion(root)).toBe('0.3.0');
  });
});
