import { join } from 'node:path';
import { loadSpecs, type Spec } from '@smokejumper/spec';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeImpact } from '../src/index';
import { PAGE_CASES } from './golden-cases-pages';
import { HINT_CASES } from './golden-cases-hints';
import { ROUTE_CASES } from './golden-cases-routes';
import { ALL, append, CACHE_DIR, check, FIXTURE, replaceIn, SPECS_DIR, writeGoldenTable, type GoldenCase } from './golden-shared';
import { commitAll, copyTree, git, initRepo, makeTempDir, removeTempDirs, scrubGitEnv, writeFile } from './helpers';

const CASES: GoldenCase[] = [...PAGE_CASES, ...HINT_CASES, ...ROUTE_CASES];

let repo: string;
let specs: Spec[];

beforeAll(async () => {
  scrubGitEnv();
  repo = join(makeTempDir('sj-golden-'), 'next-app');
  copyTree(FIXTURE, repo);
  initRepo(repo);
  commitAll(repo, 'base');
  git(repo, 'tag', 'base');
  const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
  expect(loaded.errors).toEqual([]);
  specs = loaded.specs;
  expect(specs.map((s) => s.id).sort()).toEqual(ALL);
});

afterAll(() => {
  removeTempDirs();
  writeGoldenTable();
});

describe('computeImpact golden cases on the next-app fixture', () => {
  let n = 0;
  for (const c of CASES) {
    it(c.name, async () => {
      git(repo, 'checkout', '-q', '-f', '-B', `case-${++n}`, 'base');
      git(repo, 'clean', '-fdq');
      let base = c.base ?? 'base';
      if (c.setup) {
        c.setup(repo);
        commitAll(repo, `setup: ${c.name}`);
        base = git(repo, 'rev-parse', 'HEAD').trim();
      }
      c.edit(repo);
      if (c.commit !== false) commitAll(repo, c.name);
      const result = await computeImpact({
        projectRoot: repo,
        base,
        framework: c.framework ?? 'nextjs-app',
        specs: c.specs ? c.specs(specs, repo) : specs,
        specsDir: SPECS_DIR,
        cacheDir: CACHE_DIR,
        ...(c.ignore ? { ignore: c.ignore } : {}),
        ...(c.global ? { global: c.global } : {}),
      });
      check(c.name, result, c.expected);
    });
  }

  it('excludes the working tree with workingTree: false', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'wt-off', 'base');
    git(repo, 'clean', '-fdq');
    append(repo, 'components/Map.tsx');
    writeFile(repo, 'lib/unused.ts', 'export const unused = 1;\n');
    const result = await computeImpact({ projectRoot: repo, base: 'base', workingTree: false, framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    check('workingTree: false ignores uncommitted edits', result, { affected: [], escalated: false });
    expect(result.changedFiles).toEqual([]);
  });

  it('skips the working tree by default when head is a ref other than HEAD; an explicit workingTree wins', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'head-ref', 'base');
    git(repo, 'clean', '-fdq');
    append(repo, 'components/Map.tsx');
    commitAll(repo, 'head ref');
    writeFile(repo, 'lib/unused.ts', 'export const unused = 1;\n'); // untracked: escalates when included
    const opts = { projectRoot: repo, base: 'base', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR };
    const byRef = await computeImpact({ ...opts, head: 'head-ref' });
    check('head: a branch name (working tree skipped by default)', byRef, { affected: ['about'], escalated: false });
    expect(byRef.changedFiles).toEqual([{ path: 'components/Map.tsx', status: 'M' }]);
    const explicit = await computeImpact({ ...opts, head: 'head-ref', workingTree: true });
    check('head: a branch name, workingTree: true', explicit, { affected: ALL, escalated: true, rule: 'unmapped', warning: /lib\/unused\.ts/ });
    const byHead = await computeImpact({ ...opts, head: 'HEAD' });
    check("head: 'HEAD' (working tree included by default)", byHead, { affected: ALL, escalated: true, rule: 'unmapped' });
  });

  // A case-sensitive file system resolves './badge' to nothing, which is correct; there is nothing to select.
  it.skipIf(ts.sys.useCaseSensitiveFileNames)('selects the importers of both ./Badge and ./badge on a case-insensitive file system', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'case-variants', 'base');
    git(repo, 'clean', '-fdq');
    writeFile(repo, 'components/Badge.tsx', 'export default function Badge() {\n  return <span>new</span>;\n}\n');
    replaceIn(repo, 'app/about/page.tsx', "import dynamic from 'next/dynamic';", "import dynamic from 'next/dynamic';\nimport Badge from '../../components/Badge';\n\nexport const badge = Badge;");
    replaceIn(repo, 'app/(shop)/cart/page.tsx', 'export default', "import Badge from '../../../components/badge';\n\nexport const badge = Badge;\n\nexport default");
    commitAll(repo, 'case variants setup');
    const base = git(repo, 'rev-parse', 'HEAD').trim();
    append(repo, 'components/Badge.tsx');
    commitAll(repo, 'edit Badge');
    const result = await computeImpact({ projectRoot: repo, base, framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    check('edit Badge.tsx, imported as ./Badge and ./badge', result, { affected: ['about', 'cart'], escalated: false });
  });

  it('reports the shape of an escalation: every spec, the escalating file under each, the detail', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'shape', 'base');
    git(repo, 'clean', '-fdq');
    append(repo, 'components/Map.tsx');
    append(repo, 'app/globals.css', '\nh2 { color: red; }\n');
    commitAll(repo, 'shape');
    const result = await computeImpact({ projectRoot: repo, base: 'base', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.changedFiles).toEqual([
      { path: 'app/globals.css', status: 'M' },
      { path: 'components/Map.tsx', status: 'M' },
    ]);
    expect(result.escalations).toEqual([{ file: 'app/globals.css', rule: 'global', detail: expect.stringMatching(/stylesheet/) }]);
    expect(result.affected).toEqual(ALL);
    expect(result.reason).toEqual({
      about: ['app/globals.css', 'components/Map.tsx'],
      'blog-slug': ['app/globals.css'],
      cart: ['app/globals.css'],
      index: ['app/globals.css'],
      products: ['app/globals.css'],
      'products-id': ['app/globals.css'],
    });
  });

  it('turns a git failure into a git-error escalation naming the base', async () => {
    const result = await computeImpact({ projectRoot: repo, base: 'no-such-base', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.escalations).toEqual([{ file: '', rule: 'git-error', detail: expect.stringContaining('no-such-base') }]);
    expect(result.affected).toEqual(ALL);
    expect(result.changedFiles).toEqual([]);
  });

  it('fails open as git-error when the project root is not in a git repository', async () => {
    const plain = join(makeTempDir('sj-golden-nogit-'), 'app');
    copyTree(FIXTURE, plain);
    const result = await computeImpact({ projectRoot: plain, base: 'main', framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.escalated).toBe(true);
    expect(result.affected).toEqual(ALL);
    expect(result.escalations.map((e) => e.rule)).toEqual(['git-error']);
  });

  it('fails open as git-error in a shallow clone whose history does not reach the base', async () => {
    git(repo, 'checkout', '-q', '-f', '-B', 'shallow-src', 'base');
    git(repo, 'clean', '-fdq');
    append(repo, 'components/Map.tsx');
    commitAll(repo, 'shallow source');
    const clone = join(makeTempDir('sj-golden-shallow-'), 'clone');
    git(repo, 'clone', '-q', '--depth', '1', '--branch', 'shallow-src', `file://${repo}`, clone);
    expect(git(clone, 'rev-parse', '--is-shallow-repository').trim()).toBe('true');
    const base = git(repo, 'rev-parse', 'base').trim();
    const result = await computeImpact({ projectRoot: clone, base, framework: 'nextjs-app', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.escalated).toBe(true);
    expect(result.affected).toEqual(ALL);
    expect(result.escalations).toEqual([{ file: '', rule: 'git-error', detail: expect.stringContaining(base) }]);
  });

  it('throws on an unknown framework, listing the accepted ones', async () => {
    await expect(
      computeImpact({ projectRoot: repo, base: 'base', framework: 'nextjs', specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR }),
    ).rejects.toThrow(/unknown framework "nextjs".*nextjs-app, nextjs-pages, remix, react-router, generic, astro, vite/);
  });
});

describe('computeImpact in a monorepo (project root below the git root)', () => {
  let mono: string;
  let web: string;
  let webSpecs: Spec[];

  beforeAll(async () => {
    mono = makeTempDir('sj-golden-mono-');
    web = join(mono, 'apps/web');
    copyTree(FIXTURE, web);
    writeFile(mono, 'README.md', '# Monorepo\n');
    writeFile(mono, 'packages/ui/Button.tsx', 'export const Button = () => null;\n');
    initRepo(mono);
    commitAll(mono, 'base');
    git(mono, 'tag', 'base');
    webSpecs = (await loadSpecs(join(web, SPECS_DIR), web)).specs;
  });

  const run = () => computeImpact({ projectRoot: web, base: 'base', framework: 'nextjs-app', specs: webSpecs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });

  it('ignores an ignored file outside the project root and maps the rest with project-relative paths', async () => {
    git(mono, 'checkout', '-q', '-f', '-B', 'mono-1', 'base');
    append(mono, 'README.md', '\nMore.\n');
    append(mono, 'apps/web/components/Map.tsx');
    commitAll(mono, 'mono 1');
    const result = await run();
    check('monorepo: root README.md + apps/web/components/Map.tsx', result, {
      affected: ['about'],
      escalated: false,
      ignored: ['../../README.md'],
      reason: { about: ['components/Map.tsx'] },
    });
    expect(result.changedFiles).toEqual([
      { path: 'README.md', status: 'M' },
      { path: 'apps/web/components/Map.tsx', status: 'M' },
    ]);
  });

  it('escalates a changed file outside the project root as unmapped', async () => {
    git(mono, 'checkout', '-q', '-f', '-B', 'mono-2', 'base');
    append(mono, 'packages/ui/Button.tsx');
    append(mono, 'apps/web/components/Map.tsx');
    commitAll(mono, 'mono 2');
    const result = await run();
    check('monorepo: packages/ui/Button.tsx (outside) + Map.tsx', result, {
      affected: ALL,
      escalated: true,
      rule: 'unmapped',
      warning: /\.\.\/\.\.\/packages\/ui\/Button\.tsx/,
    });
    expect(result.escalations).toEqual([{ file: '../../packages/ui/Button.tsx', rule: 'unmapped', detail: 'outside the project root' }]);
    expect(result.reason.about).toEqual(['../../packages/ui/Button.tsx', 'components/Map.tsx']);
  });
});
