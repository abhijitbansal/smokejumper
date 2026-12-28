import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from '../packages/spec/node_modules/yaml';
import { releaseProblems } from '../scripts/release-check';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const text = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
interface Job {
  needs?: string;
  if?: string;
  permissions?: Record<string, string>;
  'timeout-minutes'?: number;
  'continue-on-error'?: unknown;
  steps: Array<{ uses?: string; run?: string; if?: string; with?: Record<string, unknown>; 'continue-on-error'?: unknown }>;
}
const release = parse(text) as { on: unknown; permissions: unknown; jobs: Record<string, Job> };
const runs = (name: string): string[] => release.jobs[name]?.steps.flatMap((step) => step.run ?? []) ?? [];

describe('what a release tag must agree with', () => {
  const good = { tag: 'v1.2.3', version: '1.2.3', onMain: true, pending: [] };

  it('lets a tag of main that names the version of the package through', () => {
    expect(releaseProblems(good)).toEqual([]);
  });

  it.each([
    ['another version', { tag: 'v1.2.4' }, 'v1.2.4'],
    ['a tag with no v', { tag: '1.2.3' }, '1.2.3'],
    ['a commit that main does not hold', { onMain: false }, 'main'],
    ['a changeset that is not in the version yet', { pending: ['a-note.md'] }, 'a-note.md'],
  ])('stops at %s, and names it', (_what, change, named) => {
    const problems = releaseProblems({ ...good, ...change });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(named);
  });

  it('names every problem at once', () => {
    expect(releaseProblems({ tag: 'v9.9.9', version: '1.2.3', onMain: false, pending: ['x.md'] })).toHaveLength(3);
  });
});

describe('release workflow', () => {
  it('starts on a plain version tag and on nothing else', () => {
    expect(release.on).toEqual({ push: { tags: ['v[0-9]+.[0-9]+.[0-9]+'] } });
  });

  it('gives the right to publish to one job, and no job the right to write to the repository', () => {
    expect(release.permissions).toEqual({});
    expect(release.jobs.package?.permissions).toEqual({ actions: 'read', checks: 'read', contents: 'read' });
    expect(release.jobs.publish?.permissions).toEqual({ 'id-token': 'write' });
    expect(Object.keys(release.jobs)).toEqual(['package', 'publish']);
    expect(text).not.toMatch(/secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/);
  });

  // code of a dependency that ran beside the right to publish could publish anything
  it('runs no code of the repository or of a dependency in the job that publishes', () => {
    const steps = release.jobs.publish?.steps ?? [];
    expect(release.jobs.publish?.needs).toBe('package');
    expect(steps.map((step) => step.uses?.split('@')[0]).filter(Boolean)).toEqual(['actions/setup-node', 'actions/download-artifact']);
    expect(runs('publish')).toEqual([expect.stringMatching(/^npm install -g --ignore-scripts npm@\d+\.\d+\.\d+$/), 'npm publish --ignore-scripts --access public ./smokejumper-*.tgz']);
  });

  it('packs with pnpm, after the check of the tag and the CI run of the same commit, and tries the packed file', () => {
    const order = ['node scripts/release-check.ts', 'gh run watch', 'pnpm install --frozen-lockfile', 'pnpm pack --pack-destination', 'npx --no-install smokejumper --version'];
    const all = runs('package').join('\n');
    const at = order.map((command) => all.indexOf(command));
    expect(at.every((position) => position >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(all).toContain('--exit-status');
  });

  it('pins every action to a full commit id with the tag in a comment (D153)', () => {
    const lines = text.split('\n').filter((line) => /^\s*-?\s*uses:/.test(line));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/@[0-9a-f]{40} # v\d+/);
  });

  it('hides no failure and puts no expression into a script', () => {
    for (const [name, job] of Object.entries(release.jobs)) {
      expect(job['timeout-minutes'], name).toBeGreaterThan(0);
      expect([job.if, job['continue-on-error']], name).toEqual([undefined, undefined]);
      for (const step of job.steps) expect([step.if, step['continue-on-error']], `${name}: ${step.run}`).toEqual([undefined, undefined]);
      expect(runs(name).filter((run) => run.includes('${{'))).toEqual([]);
    }
    expect(text).not.toMatch(/\|\| true/);
  });
});
