import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Bump = 'major' | 'minor' | 'patch';

const ORDER: readonly Bump[] = ['patch', 'minor', 'major'];

/** The bump a changeset file asks for `smokejumper`, or null: `'smokejumper': minor` in its frontmatter. */
export function bumpOf(changeset: string): Bump | null {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(changeset)?.[1] ?? '';
  const level = /^['"]?smokejumper['"]?:\s*(major|minor|patch)\s*$/m.exec(front)?.[1];
  return level === undefined ? null : (level as Bump);
}

/** The largest of the bumps, as changesets applies it: one release, one bump. */
export function largestBump(levels: ReadonlyArray<Bump | null>): Bump | null {
  let largest: Bump | null = null;
  for (const level of levels) {
    if (level !== null && (largest === null || ORDER.indexOf(level) > ORDER.indexOf(largest))) largest = level;
  }
  return largest;
}

/** `version` after `bump`; a version with no bump pending is itself. */
export function applyBump(version: string, bump: Bump | null): string {
  if (bump === null) return version;
  const [major, minor, patch] = version.split('.').map(Number) as [number, number, number];
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/**
 * The version the next `changeset version` will give `smokejumper`: the version of `packages/cli/package.json` with the largest
 * bump of the pending changesets of `.changeset/` applied. The skill, `docs/review.md` and the other docs pin the install to it
 * before the release (D381): the version bump itself is the owner's release step (docs/releasing.md step 3), and after it the
 * changesets are gone and this is the version of the package.
 */
export function releaseVersion(root: string): string {
  const cli = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')) as { version: string };
  const dir = join(root, '.changeset');
  const levels = readdirSync(dir)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .map((name) => bumpOf(readFileSync(join(dir, name), 'utf8')));
  return applyBump(cli.version, largestBump(levels));
}
