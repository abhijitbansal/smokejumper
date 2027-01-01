import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { browserTestFiles, changedPaths, dependentsOf, FULL_REASON, outputsOf, planFor, planOfRun, shardsOf, type Times } from '../scripts/ci-plan.ts';
import { collectWorkspace } from './boundaries';
import { makeTempDir } from './helpers/tmp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALL = ['ai', 'checks', 'cli', 'core', 'impact', 'report', 'spec'];

describe('planFor picks the jobs of a pull request from its changed paths', () => {
  it.each([
    ['a doc', ['docs/cli.md']],
    ['the decision log and a changeset', ['docs/DECISIONS.md', '.changeset/quiet-cats.md']],
    ['a picture of the docs', ['docs/diagrams/run.png']],
    ['the root texts', ['README.md', 'CONTRIBUTING.md', 'AGENTS.md', 'LICENSE']],
    ['the skill and the slash commands', ['skills/smokejumper/SKILL.md', 'commands/run.md']],
    ['a rule file for agents', ['.agents/skills/test-quality/SKILL.md']],
    ['the site, which its own workflow builds', ['site/index.html', 'site/src/main.ts']],
  ])('%s: no browser test, no eval, no typecheck', (_name, paths) => {
    expect(planFor(paths)).toMatchObject({ mode: 'texts', packages: [], code: false, evaluate: false });
  });

  it.each([
    ['spec', 'packages/spec/src/index.ts', ALL],
    ['core', 'packages/core/src/run-dir.ts', ['ai', 'checks', 'cli', 'core', 'report']],
    ['checks', 'packages/checks/src/overflow.ts', ['checks', 'cli']],
    ['ai', 'packages/ai/src/judge.ts', ['ai', 'cli']],
    ['impact', 'packages/impact/src/graph.ts', ['cli', 'impact']],
    ['report', 'packages/report/src/html/theme.ts', ['cli', 'report']],
    ['cli', 'packages/cli/src/session.ts', ['cli']],
    ['the tests of core', 'packages/core/test/run-harness.ts', ['ai', 'checks', 'cli', 'core', 'report']],
  ])('%s: its browser tests and those of the packages that depend on it, with the eval', (_name, path, packages) => {
    expect(planFor([path])).toMatchObject({ mode: 'packages', packages, code: true, evaluate: true });
  });

  it('adds up two packages, and a text beside code takes nothing away', () => {
    expect(planFor(['packages/checks/src/a11y.ts', 'packages/ai/src/judge.ts', 'docs/ai.md']).packages).toEqual(['ai', 'checks', 'cli']);
  });

  it.each([
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'tsconfig.json',
    'vitest.config.ts',
    'vitest.setup.ts',
    '.github/workflows/ci.yml',
    '.github/workflows/site.yml',
    'action/action.yml',
    'scripts/eval.ts',
    'test/helpers/browser.ts',
    'test/browser-times.json',
    'fixtures/buggy-shop/manifest.json',
    'fixtures/buggy-shop/README.md',
    'packages/cli/package.json',
    'packages/cli/tsup.config.ts',
    'packages/newcomer/src/index.ts',
    'packages/core/src',
    'something-new.txt',
    'docs',
    'docs/../package.json',
    '',
  ])('%j: everything, also beside a text', (path) => {
    expect(planFor(['docs/cli.md', path])).toMatchObject({ mode: 'full', packages: ALL, code: true, evaluate: true, reason: expect.stringContaining(JSON.stringify(path)) });
  });

  it('runs everything when the changed paths are not known or there are none', () => {
    expect(planFor(null)).toMatchObject({ mode: 'full', packages: ALL, evaluate: true, reason: FULL_REASON.unknown });
    expect(planFor([])).toMatchObject({ mode: 'full', packages: ALL, evaluate: true, reason: FULL_REASON.unknown });
  });
});

describe('planOfRun picks the jobs of one run of the workflow', () => {
  const texts = () => ['docs/cli.md'];

  it('reads the changed paths of a pull request into main', () => {
    expect(planOfRun('pull_request', 'main', texts).mode).toBe('texts');
  });

  // its base may be red: moved to main later, the pull request would bring the code of that base with the green check of a text
  it('runs everything for a pull request into another branch, whatever it changes', () => {
    expect(planOfRun('pull_request', 'feat/stacked', texts)).toMatchObject({ mode: 'full', reason: FULL_REASON.stacked, code: true, evaluate: true });
  });

  it.each([
    ['a push to main', 'push', ''],
    ['a pull request whose base is not known', 'pull_request', undefined],
  ])('runs everything for %s', (_name, event, base) => {
    expect(planOfRun(event, base, texts)).toMatchObject({ mode: 'full', code: true, evaluate: true });
  });
});

describe('the package graph of the plan', () => {
  // the graph is read from the package files, so a new edge can never be missing here
  it('is the one of the package files', () => {
    const packages = collectWorkspace(root).filter((p) => existsSync(join(root, 'packages', p.name.replace('@smokejumper/', '').replace(/^smokejumper$/, 'cli'))));
    const short = (name: string): string => (name === 'smokejumper' ? 'cli' : name.replace('@smokejumper/', ''));
    expect(packages.map((p) => short(p.name)).sort()).toEqual(ALL);
    const edges = packages.flatMap((p) => p.deps.map(short).filter((dep) => ALL.includes(dep)).map((dep) => [dep, short(p.name)] as const));
    expect(edges.length).toBeGreaterThan(10);
    for (const [dep, user] of edges) expect(dependentsOf(dep), `${user} depends on ${dep}`).toContain(user);
  });

  // A test may borrow a helper of another package. That is safe only when a change there runs this test too.
  it('covers every file that a test borrows from another package', () => {
    const missing: string[] = [];
    let borrowed = 0;
    for (const pkg of ALL) {
      const dir = join(root, 'packages', pkg, 'test');
      for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
        if (!name.endsWith('.ts') || name.split(sep).includes('fixtures')) continue;
        const file = join(dir, name);
        for (const [, spec] of readFileSync(file, 'utf8').matchAll(/(?:from|import\()\s*'(\.\.?\/[^']+)'/g)) {
          const [top, other] = relative(root, resolve(dirname(file), spec as string)).split(sep);
          if (top !== 'packages' || other === pkg || other === undefined || !ALL.includes(other)) continue;
          borrowed += 1;
          if (!dependentsOf(other).includes(pkg)) missing.push(`${relative(root, file)} -> ${spec}`);
        }
      }
    }
    expect(missing).toEqual([]);
    expect(borrowed).toBeGreaterThan(20); // the scan did read such imports
  });
});

describe('shardsOf splits the browser tests by measured time', () => {
  const times: Times = { 'a.ts': 100, 'b.ts': 60, 'c.ts': 50, 'd.ts': 10 };

  it('puts the longest file first and each next one where the least time is', () => {
    expect(shardsOf(['a.ts', 'b.ts', 'c.ts', 'd.ts'], times, 2)).toEqual([['a.ts', 'd.ts'], ['b.ts', 'c.ts']]);
  });

  it('gives the same answer whatever the order of the files', () => {
    expect(shardsOf(['d.ts', 'c.ts', 'b.ts', 'a.ts'], times, 2)).toEqual(shardsOf(['a.ts', 'b.ts', 'c.ts', 'd.ts'], times, 2));
  });

  it('counts a file with no measured time as a middle one, and still runs it', () => {
    const shards = shardsOf(['a.ts', 'new.ts', 'd.ts'], times, 3);
    expect(shards.flat().sort()).toEqual(['a.ts', 'd.ts', 'new.ts']);
  });

  it('makes no empty shard when there are fewer files than shards, and none for no file', () => {
    expect(shardsOf(['a.ts'], times, 6)).toEqual([['a.ts']]);
    expect(shardsOf([], times, 6)).toEqual([]);
  });

  it('runs every browser test file of the repository in exactly one shard', () => {
    const real = JSON.parse(readFileSync(join(root, 'test', 'browser-times.json'), 'utf8')) as Times;
    const files = browserTestFiles(root, null);
    const onDisk = ['packages', 'test'].flatMap((top) =>
      readdirSync(join(root, top), { recursive: true, encoding: 'utf8' })
        .map((name) => `${top}/${name.split(sep).join('/')}`)
        .filter((name) => name.endsWith('.browser.test.ts') && !/\/(node_modules|dist)\/|\/test\/fixtures\//.test(name)),
    );
    expect(files).toEqual(onDisk.sort());
    expect(files.length).toBeGreaterThan(100);
    expect(shardsOf(files, real, 6).flat().sort()).toEqual(files);
  });

  it('takes the tests of the named packages only, and the repository-wide ones always', () => {
    const files = browserTestFiles(root, ['checks', 'cli']);
    expect([...new Set(files.map((f) => f.split('/').slice(0, 2).join('/')))].sort()).toEqual([
      'packages/checks',
      'packages/cli',
      'test/block-non-loopback.browser.test.ts',
      'test/shared-browser.browser.test.ts',
      'test/static-server.browser.test.ts',
    ]);
  });
});

describe('outputsOf tells the workflow what to run', () => {
  const texts = planFor(['README.md']);
  const code = planFor(['packages/checks/src/a11y.ts']);

  it('refuses a change of code for which it found no browser test file, instead of leaving them out', () => {
    expect(() => outputsOf(planFor(['packages/core/src/run-dir.ts']), [], false)).toThrow('no browser test file');
  });

  it('only the unit tests for texts', () => {
    expect(outputsOf(texts, [], false)).toEqual({ run: ['unit'], nodes: ['24'], shards: [] });
  });

  it('every job for code, the Action run included, and the browser tests and the eval on the oldest Node only on main', () => {
    const run = ['unit', 'oldest', 'types', 'browser', 'eval', 'action'];
    const shards = [{ name: '1 of 2', files: 'a.ts b.ts' }, { name: '2 of 2', files: 'c.ts' }];
    expect(outputsOf(code, [['a.ts', 'b.ts'], ['c.ts']], false)).toEqual({ run, nodes: ['24'], shards });
    expect(outputsOf(code, [['a.ts', 'b.ts'], ['c.ts']], true)).toEqual({ run, nodes: ['24', '22.18.0'], shards });
  });

  it.each(['a b.ts', 'a;rm.ts', '$(x).ts', "a'.ts"])('refuses a test file named %j, which a shell would read as more than a name', (file) => {
    expect(() => outputsOf(code, [[file]], false)).toThrow(/a name CI cannot pass on/);
  });
});

describe('changedPaths reads a pull request from its merge commit', () => {
  const repoWith = async (merge: boolean): Promise<string> => {
    const repo = await makeTempDir('sj-ci-plan-');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' });
    const commit = (name: string, text: string): void => {
      writeFileSync(join(repo, name), text);
      git('add', '-A');
      git('commit', '-q', '-m', name);
    };
    git('init', '-q', '-b', 'main');
    commit('old.md', 'the same text, so that git sees a rename\n');
    git('switch', '-q', '-c', 'work');
    git('mv', 'old.md', 'new name.md');
    git('commit', '-q', '-m', 'rename');
    commit('one.ts', '1');
    git('switch', '-q', 'main');
    commit('of-main.ts', 'came to main meanwhile');
    if (merge) git('merge', '-q', '--no-edit', 'work');
    return repo;
  };

  it('lists every commit of the branch and both names of a rename, and nothing that main got meanwhile', async () => {
    expect(changedPaths(await repoWith(true))?.sort()).toEqual(['new name.md', 'old.md', 'one.ts']);
  });

  it('knows nothing when HEAD is no merge, so that everything runs', async () => {
    const said = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(changedPaths(await repoWith(false))).toBeNull();
      expect(said).toHaveBeenCalledWith(expect.stringContaining('everything runs'));
    } finally {
      said.mockRestore();
    }
  });
});
