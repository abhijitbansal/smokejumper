import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { computeImpact } from '../src/index';
import { commitAll, git, initRepo, makeTempDir, removeTempDirs, scrubGitEnv, writeFile, writeFiles } from './helpers';

const SPECS_DIR = 'smokejumper/specs';
const CACHE_DIR = '.smokejumper/cache';

beforeAll(() => scrubGitEnv());
afterAll(() => removeTempDirs());

describe('computeImpact with a head other than the checkout', () => {
  let repo: string;
  let spec: Spec;
  let checkoutSha: string;

  beforeAll(() => {
    repo = makeTempDir('sj-headref-');
    writeFiles(repo, { 'site/index.html': '<h1>home</h1>\n', 'package.json': '{"name":"site"}\n' });
    initRepo(repo);
    commitAll(repo, 'base');
    git(repo, 'tag', 'base');
    git(repo, 'checkout', '-q', '-b', 'feature');
    writeFile(repo, 'site/index.html', '<h1>home on feature</h1>\n');
    commitAll(repo, 'feature change');
    git(repo, 'checkout', '-q', 'main');
    checkoutSha = git(repo, 'rev-parse', 'HEAD').trim();
    spec = parseSpec('---\nroute: /\npurpose: The home page.\nsources:\n  - "site/**"\nstatus: approved\n---\n', join(repo, SPECS_DIR, 'home.md'), repo).spec;
  });

  const run = (head: string) =>
    computeImpact({ projectRoot: repo, base: 'base', head, framework: 'generic', specs: [spec], specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
  const headWarnings = (warnings: string[]) => warnings.filter((w) => w.startsWith('--head'));

  it('warns that the graph and the specs come from the checkout, naming the checked-out commit', async () => {
    const result = await run('feature');
    expect(headWarnings(result.warnings)).toEqual([
      `--head feature is not the checked-out commit: the import graph and the specs are read from the checkout (${checkoutSha.slice(0, 7)}), not from feature`,
    ]);
    // The diff is still main...feature, so the change itself is selected.
    expect(result).toMatchObject({ affected: ['home'], escalated: false });
  });

  it.each([
    ['HEAD', () => 'HEAD'],
    ['the checked-out branch', () => 'main'],
    ['the full SHA of the checkout', () => checkoutSha],
  ])('adds no warning for %s (control)', async (_name, head) => {
    const result = await run(head());
    expect(headWarnings(result.warnings)).toEqual([]);
  });

  it('still escalates as git-error for a head that does not exist, without a head warning', async () => {
    const result = await run('no-such-ref');
    expect(result.escalations.map((e) => e.rule)).toEqual(['git-error']);
    expect(headWarnings(result.warnings)).toEqual([]);
  });
});
