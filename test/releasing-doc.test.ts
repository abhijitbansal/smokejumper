import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const doc = readFileSync(join(root, 'docs', 'releasing.md'), 'utf8');
const steps = doc.slice(doc.indexOf('## Steps'), doc.indexOf('## After the release'));
const after = doc.slice(doc.indexOf('## After the release'));

// The releases ship without CI support (D196): no Action run, no Action reference to resolve. The release tag (v0.2.0 in
// the worked example) is a plain release tag. The npm publish is what makes the version public, so the tag must exist,
// pushed, before it.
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
      [7, 'Publish (the owner, logged in to npm), from `main` at `v0.2.0` with a clean tree'],
      [8, 'Push the publish tag'],
      [9, 'Verify'],
    ]);
  });

  it('creates the v0.2.0 tag after the release commit is made', () => {
    expect(at('chore(release): smokejumper 0.2.0')).toBeGreaterThan(-1);
    expect(at('git tag v0.2.0')).toBeGreaterThan(at('chore(release): smokejumper 0.2.0'));
  });

  // A tag made before the build and package checks would name a tree they never looked at; the squash merge is a new
  // commit, so the tag goes on it only after its tree is checked to be the one the release branch tested.
  it('tags the merge after the build and the package check, once its tree equals the release branch', () => {
    const diff = at('git diff --quiet origin/release/v0.2.0 main');
    expect(diff).toBeGreaterThan(at('Check the package'));
    expect(at('git tag v0.2.0')).toBeGreaterThan(diff);
  });

  // Nobody pushes to main (AGENTS.md): the release commit lands through a pull request, and only the tag is pushed.
  it('pushes only the v0.2.0 tag, never main, and before changeset publish', () => {
    const push = at('git push origin v0.2.0');
    expect(push).toBeGreaterThan(-1);
    expect(push).toBeLessThan(at('changeset publish'));
    expect(steps).not.toMatch(/git push origin main\b/);
  });

  // Every release tag carries the untested action/ folder; a workflow that pinned the folder to one would run that folder.
  it('says the v0.2.0 tag, like v0.1.0, holds the untested action/ folder and is not to be used as a reference', () => {
    const tagStep = steps.slice(at('Merge, then tag the merge'), at('Publish (the owner'));
    expect(tagStep).toMatch(/`v0\.2\.0` tag holds the untested `action\/` folder, as `v0\.1\.0` does/);
    expect(tagStep).toMatch(/must not be referenced/);
  });

  it('does not leave the release tag for after the release', () => {
    expect(after).not.toMatch(/git tag v\d/);
  });

  // v0.1.0 is tagged and published: its one-off instructions would have the owner repeat them.
  it('keeps none of the one-off wording of the first release', () => {
    for (const gone of ['release/v0.1.0', 'v0-1-0.md', 'smokejumper-0.1.0.tgz', 'chore(release): smokejumper 0.1.0', 'git tag v0.1.0', 'nothing is registered yet']) {
      expect(doc, gone).not.toContain(gone);
    }
  });

  it('names the version and the changesets of the 0.2.0 release plan in step 2', () => {
    const plan = steps.slice(at('**Check the release plan.**'), at('**Set the version.**'));
    expect(plan).toContain('smokejumper -> 0.2.0');
    expect([...plan.matchAll(/`(v0-2-[\w-]+\.md)`/g)].map((m) => m[1]).sort()).toEqual([
      'v0-2-analyze.md',
      'v0-2-auth-from-chrome.md',
      'v0-2-browser-ws-error.md',
      'v0-2-compact-specs.md',
      'v0-2-named-runs.md',
      'v0-2-packaging.md',
      'v0-2-perf-capture.md',
      'v0-2-report.md',
      'v0-2-security-check.md',
      'v0-2-stalled-pages.md',
    ]);
  });

  // changesets moves the package version only; the other pins move by hand (D235), and the commit must carry them all.
  it('stages every file whose version moves, and the deleted changesets, in the release commit', () => {
    const set = steps.slice(at('**Set the version.**'), at('**Build.**'));
    const staged = set.split('\n').filter((line) => line.trim().startsWith('git add'));
    const files = staged.join(' ').split(/\s+/);
    for (const file of ['packages/cli/package.json', 'packages/cli/CHANGELOG.md', '.claude-plugin/plugin.json', 'skills/smokejumper/SKILL.md', 'docs/review.md']) {
      expect(files, file).toContain(file);
    }
    expect(staged.map((line) => line.trim())).toContain('git add -u .changeset');
  });

  // No test reads the sentence "pinned to version x" of the skill, so only the release step can remind the owner of it.
  it('tells the owner to move the version the skill states in prose', () => {
    const set = steps.slice(at('**Set the version.**'), at('**Build.**'));
    expect(set).toContain('"pinned to version 0.2.0"');
  });

  // The list in step 5 is written by hand, and the build copies whatever the folder holds.
  it('lists in step 5 exactly the skill files that exist under skills/smokejumper', () => {
    const check = steps.slice(at('**Check the package.**'), at('Merge, then tag the merge'));
    const listed = [...check.matchAll(/`(skills\/smokejumper\/[^`*]+\.md)`/g)].map((m) => m[1]).sort();
    const onDisk = readdirSync(join(root, 'skills', 'smokejumper'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.md'))
      .map((file) => `skills/smokejumper/${file.replaceAll('\\', '/')}`)
      .sort();
    expect(listed).toEqual(onDisk);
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
