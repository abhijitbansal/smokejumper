import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CI_FILE = join(root, '.github', 'workflows', 'ci.yml');
const text = readFileSync(CI_FILE, 'utf8');
interface CiJob {
  needs?: string | string[];
  if?: string;
  outputs?: Record<string, string>;
  'continue-on-error'?: unknown;
  'timeout-minutes'?: number;
  steps: Array<{ run?: string; if?: string; 'continue-on-error'?: unknown; env?: Record<string, string> }>;
}
const ci = parse(text) as { on: Record<string, unknown>; permissions?: Record<string, string>; jobs: Record<string, CiJob> };

describe('ci workflow', () => {
  it('only reads the repository, at the workflow level', () => {
    expect(ci.permissions).toEqual({ contents: 'read' });
  });

  it('pins every action to a full commit id with the tag in a comment (D153)', () => {
    const lines = text.split('\n').filter((l) => /^\s*-?\s*uses:/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/@[0-9a-f]{40} # v\d+/);
  });

  it('still runs on pull requests and on pushes to main, and on nothing else', () => {
    expect(Object.keys(ci.on).sort()).toEqual(['pull_request', 'push']);
    expect(ci.on.push).toEqual({ branches: ['main'] });
  });

  // `verify` is the required check of main (D524): a job it does not wait for could fail and the pull request would still merge
  it('has one last job named verify that waits for every other job and runs whatever they did', () => {
    const { verify, ...others } = ci.jobs;
    expect([...(verify?.needs as string[])].sort()).toEqual(Object.keys(others).sort());
    expect(verify?.if).toBe('always()');
    expect(verify?.steps.at(-1)).toEqual({ env: { NEEDS: '${{ toJSON(needs) }}' }, run: 'node scripts/ci-verify.ts' });
  });

  it('leaves a job out only on the word of the plan, and never the unit tests', () => {
    const { plan, unit, verify: _verify, ...planned } = ci.jobs;
    expect([plan?.if, unit?.if, unit?.needs]).toEqual([undefined, undefined, undefined]);
    expect(Object.keys(planned).sort()).toEqual(['browser', 'eval', 'oldest', 'types']);
    for (const [name, job] of Object.entries(planned)) {
      expect(job.needs, name).toBe('plan');
      expect(job.if, name).toBe(`contains(fromJSON(needs.plan.outputs.run), '${name}')`);
    }
    expect(Object.keys(plan?.outputs ?? {}).sort()).toEqual(['nodes', 'run', 'shards']);
  });

  it.each([
    ['unit', 'unit'],
    ['oldest', 'unit'],
  ])('splits the unit tests of the job %s into as many parts as it starts, so none is left out', (name, project) => {
    const job = ci.jobs[name] as CiJob & { strategy: { matrix: { shard: number[] } } };
    const command = job.steps.at(-1)?.run ?? '';
    const parts = Number(/^pnpm exec vitest run --project (\w+) --shard=\$\{\{ matrix\.shard \}\}\/(\d+)$/.exec(command)?.[2]);
    expect(command).toContain(`--project ${project} `);
    expect(job.strategy.matrix.shard).toEqual(Array.from({ length: parts }, (_, i) => i + 1));
  });

  it('runs in each job what its name says', () => {
    const runs = Object.fromEntries(Object.entries(ci.jobs).map(([name, job]) => [name, job.steps.flatMap((step) => step.run ?? [])]));
    expect(runs.plan).toEqual(['node scripts/ci-plan.ts']);
    expect(runs.types).toEqual(expect.arrayContaining(['pnpm typecheck', 'pnpm build']));
    expect(runs.browser?.at(-1)).toBe('echo "$FILES" | xargs pnpm exec vitest run --project browser');
    expect(runs.eval).toContain('pnpm eval');
  });

  it('hides no failure: no step or job may fail unseen, none is conditional, and each job has a time limit', () => {
    for (const [name, job] of Object.entries(ci.jobs)) {
      expect(job['timeout-minutes'], name).toBeLessThanOrEqual(15);
      expect(job['continue-on-error'], name).toBeUndefined();
      for (const step of job.steps) expect([step.if, step['continue-on-error']], `${name}: ${step.run}`).toEqual([undefined, undefined]);
    }
    expect(text).not.toMatch(/\|\| true|--retry/);
  });
});

// Final review (skill-site F8): the site is outside the workspace and `ci.yml` never touches it, and `pages.yml` runs only on a push
// to main, so a pull request that broke the site, or that renamed a flag the site shows, merged green. This workflow builds the site
// and checks its commands on a pull request that touches the site or the docs the check reads.
const SITE_FILE = join(root, '.github', 'workflows', 'site.yml');
const siteText = readFileSync(SITE_FILE, 'utf8');
interface Step {
  name?: string;
  uses?: string;
  run?: string;
  'working-directory'?: string;
}
const site = parse(siteText) as { on: { pull_request?: { paths?: string[] } } & Record<string, unknown>; permissions?: Record<string, string>; jobs: Record<string, { steps: Step[] }> };
const siteSteps = Object.values(site.jobs).flatMap((job) => job.steps);

describe('site workflow', () => {
  it('only reads the repository, at the workflow level', () => {
    expect(site.permissions).toEqual({ contents: 'read' });
  });

  it('pins every action to a full commit id with the tag in a comment, as ci.yml and pages.yml do (D153)', () => {
    const lines = siteText.split('\n').filter((l) => /^\s*-?\s*uses:/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/@[0-9a-f]{40} # v\d+/);
  });

  it('runs on pull requests that touch the site, the docs its commands are checked against and itself, and on nothing else', () => {
    expect(Object.keys(site.on)).toEqual(['pull_request']);
    // the exact list: a file `check-commands.mjs` reads that is left out would let a pull request that breaks the check merge green
    expect([...(site.on.pull_request?.paths ?? [])].sort()).toEqual(
      [
        'site/**',
        'docs/cli.md',
        'docs/review.md',
        'docs/quickstart.md',
        'docs/uninstall.md',
        'README.md',
        'skills/smokejumper/SKILL.md',
        'commands/**',
        'packages/cli/src/init/config-template.ts',
        'packages/spec/src/config-reference.ts',
        'packages/report/src/html/theme.ts',
        '.github/workflows/site.yml',
      ].sort(),
    );
  });

  it('installs the site on its own (--ignore-workspace), builds it and runs check:commands, all inside site/', () => {
    const runs = siteSteps.filter((s) => s.run !== undefined);
    const install = runs.find((s) => s.run?.includes('install'));
    expect(install?.run).toContain('--ignore-workspace');
    expect(install?.run).toContain('--frozen-lockfile');
    expect(runs.find((s) => s.run === 'pnpm run build')).toBeDefined();
    expect(runs.find((s) => s.run === 'pnpm run check:commands')).toBeDefined();
    // check:build reads dist/, so it comes after the build (try-page review T26: removing it used to pass)
    const order = runs.map((s) => s.run);
    expect(order.indexOf('pnpm run check:build')).toBeGreaterThan(order.indexOf('pnpm run build'));
    for (const step of runs) expect(step['working-directory']).toBe('site');
  });

  it('does not deploy: it has no pages permission and no deploy action', () => {
    expect(siteText).not.toMatch(/deploy-pages|upload-pages-artifact|pages:\s*write/);
  });
});

// Try-page review T26: pages.yml deployed with neither site check, so a push that broke a command or the markup went live.
describe('pages workflow', () => {
  const pages = parse(readFileSync(join(root, '.github', 'workflows', 'pages.yml'), 'utf8')) as { jobs: Record<string, { steps: Step[] }> };
  const buildSteps = pages.jobs.build?.steps ?? [];
  const runs = buildSteps.map((s) => s.run ?? s.uses ?? '');

  it('builds, checks the commands and the build, and only then uploads the site', () => {
    const at = (needle: string): number => runs.findIndex((r) => r.startsWith(needle));
    expect(at('pnpm run build'), 'the build step').toBeGreaterThan(-1);
    expect(at('pnpm run check:commands')).toBeGreaterThan(at('pnpm run build'));
    expect(at('pnpm run check:build')).toBeGreaterThan(at('pnpm run build'));
    expect(at('actions/upload-pages-artifact')).toBeGreaterThan(at('pnpm run check:build'));
    expect(at('actions/upload-pages-artifact')).toBeGreaterThan(at('pnpm run check:commands'));
  });

  it('runs the checks inside site/', () => {
    for (const step of buildSteps.filter((s) => s.run?.startsWith('pnpm run check:'))) expect(step['working-directory']).toBe('site');
  });
});
