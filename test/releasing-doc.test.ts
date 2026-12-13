import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const doc = readFileSync(join(root, 'docs', 'releasing.md'), 'utf8');
const steps = doc.slice(doc.indexOf('## Steps'), doc.indexOf('## After the release'));
const after = doc.slice(doc.indexOf('## After the release'));

// 0.1.0 ships without CI support (D196): no Action run, no Action reference to resolve. The v0.1.0 tag is a plain release
// tag. The npm publish is what makes the package public, so the tag must exist, pushed, before it.
describe('docs/releasing.md step order', () => {
  const at = (needle: string): number => steps.indexOf(needle);
  const headings = [...steps.matchAll(/^(\d+)\. \*\*([^*]+?)\.?\*\*/gm)].map((m) => [Number(m[1]), m[2]] as const);

  it('lists nine numbered steps in order, with no step left from the Action run', () => {
    expect(headings).toEqual([
      [1, 'Gate'],
      [2, 'Check the release plan'],
      [3, 'Set the version'],
      [4, 'Build'],
      [5, 'Check the package'],
      [6, 'Merge, then tag the merge'],
      [7, 'Publish (the owner, logged in to npm), from `main` at `v0.1.0` with a clean tree'],
      [8, 'Push the publish tag'],
      [9, 'Verify'],
    ]);
  });

  it('creates the v0.1.0 tag after the release commit is made', () => {
    expect(at('chore(release): smokejumper 0.1.0')).toBeGreaterThan(-1);
    expect(at('git tag v0.1.0')).toBeGreaterThan(at('chore(release): smokejumper 0.1.0'));
  });

  // A tag made before the build and package checks would name a tree they never looked at; the squash merge is a new
  // commit, so the tag goes on it only after its tree is checked to be the one the release branch tested.
  it('tags the merge after the build and the package check, once its tree equals the release branch', () => {
    const diff = at('git diff --quiet origin/release/v0.1.0 main');
    expect(diff).toBeGreaterThan(at('Check the package'));
    expect(at('git tag v0.1.0')).toBeGreaterThan(diff);
  });

  // Nobody pushes to main (AGENTS.md): the release commit lands through a pull request, and only the tag is pushed.
  it('pushes only the v0.1.0 tag, never main, and before changeset publish', () => {
    const push = at('git push origin v0.1.0');
    expect(push).toBeGreaterThan(-1);
    expect(push).toBeLessThan(at('changeset publish'));
    expect(steps).not.toMatch(/git push origin main\b/);
  });

  // The v0.1.0 tag carries the untested action/ folder; a workflow that pinned the folder to it would run that folder.
  it('says the v0.1.0 tag holds the untested action/ folder and is not to be used as a reference', () => {
    const tagStep = steps.slice(at('Merge, then tag the merge'), at('Publish (the owner'));
    expect(tagStep).toMatch(/`v0\.1\.0` tag holds the untested `action\/` folder/);
    expect(tagStep).toMatch(/must not be referenced/);
  });

  it('does not leave the v0.1.0 tag for after the release', () => {
    expect(after).not.toContain('git tag v0.1.0');
  });

  // CI is deferred: the Action has not run on a runner, so the release neither runs it nor checks its reference.
  it('does not run or verify the GitHub Action, and does not install the tarball into a throwaway repository', () => {
    for (const gone of ['Action', 'action@', 'throwaway', 'set -m', '--with-deps', 'traces/**', 'unable to resolve']) {
      expect(steps, gone).not.toContain(gone);
    }
    for (const gone of ['action@', 'throwaway', 'set -m', 'P15']) expect(doc, gone).not.toContain(gone);
  });

  it('refers only to steps that exist', () => {
    const referred = [...doc.matchAll(/\bsteps? (\d+)/g)].map((m) => Number(m[1]));
    expect(referred.length).toBeGreaterThan(0);
    for (const n of referred) expect(n).toBeLessThanOrEqual(headings.length);
  });
});
