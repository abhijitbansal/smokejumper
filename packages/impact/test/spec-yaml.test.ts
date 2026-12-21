import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadSpecs } from '@smokejumper/spec';
import { computeImpact } from '../src/index';
import { commitAll, git, initRepo, makeTempDir, moveFile, removeFile, removeTempDirs, scrubGitEnv, writeFile } from './helpers';

const SPECS_DIR = 'smokejumper/specs';
const CACHE_DIR = '.smokejumper/cache';
const YAML = `${SPECS_DIR}/specs.yaml`;
const MORE = `${SPECS_DIR}/more.yml`;

const entry = (id: string, purpose: string) => `${id}:\n  route: /${id}\n  purpose: ${purpose}\n`;
const SPECS_YAML = `${entry('a', 'A')}${entry('b', 'B')}`;
const MORE_YML = `${entry('d', 'D')}${entry('e', 'E')}`;
const C_MD = '---\nroute: /c\npurpose: C\n---\n';

beforeAll(() => scrubGitEnv());
afterAll(() => removeTempDirs());

describe('computeImpact with a YAML spec file', () => {
  let repo: string;

  beforeAll(() => {
    repo = makeTempDir('sj-spec-yaml-');
    writeFile(repo, YAML, SPECS_YAML);
    writeFile(repo, `${SPECS_DIR}/c.md`, C_MD);
    writeFile(repo, 'package.json', '{"name":"site"}\n');
    initRepo(repo);
    commitAll(repo, 'base');
    git(repo, 'tag', 'base');
  });

  beforeEach(() => {
    git(repo, 'checkout', '-q', '-f', '-B', 'work', 'base');
    git(repo, 'clean', '-fdq');
  });

  const run = async () => {
    const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
    expect(loaded.errors).toEqual([]);
    return computeImpact({ projectRoot: repo, base: 'base', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
  };

  it('selects only the spec whose entry changed in specs.yaml', async () => {
    writeFile(repo, YAML, SPECS_YAML.replace('purpose: B', 'purpose: B2'));
    expect(await run()).toMatchObject({ affected: ['b'], escalated: false, reason: { b: [YAML] }, warnings: [] });
  });

  it('does not read a changed specs.yaml over 5 MiB, selects every spec in it and says why (D424)', async () => {
    const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
    // grown after the specs were loaded: the loader itself refuses a file of this size
    writeFile(repo, YAML, `${SPECS_YAML.replace('purpose: B', 'purpose: B2')}# ${'x'.repeat(5 * 1024 * 1024)}\n`);

    const result = await computeImpact({ projectRoot: repo, base: 'base', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });

    expect(result.affected).toEqual(['a', 'b']);
    expect(result.warnings).toEqual([`${YAML}: cannot compare with the base version (it is larger than 5 MiB, so it was not read); selecting every spec in it`]);
  });

  it('selects nothing for a comment-only edit of specs.yaml, and does not escalate', async () => {
    writeFile(repo, YAML, `# a note\n${SPECS_YAML.replace('route: /a', 'route: /a # home')}\n`);
    const result = await run();
    expect([result.affected, result.escalated, result.ignoredFiles, result.warnings]).toEqual([[], false, [], []]);
    expect(result.changedFiles).toEqual([{ path: YAML, status: 'M' }]);
  });

  it('compares an uncommitted edit of specs.yaml with the merge base too', async () => {
    writeFile(repo, YAML, SPECS_YAML.replace('purpose: A', 'purpose: A2'));
    expect((await run()).affected).toEqual(['a']);
  });

  it('compares a committed edit of specs.yaml with the merge base, not with the commit before it', async () => {
    writeFile(repo, YAML, SPECS_YAML.replace('purpose: A', 'purpose: A2'));
    commitAll(repo, 'edit a');
    writeFile(repo, YAML, SPECS_YAML.replace('purpose: A', 'purpose: A2').replace('purpose: B', 'purpose: B2'));
    commitAll(repo, 'edit b');
    expect((await run()).affected).toEqual(['a', 'b']);
  });

  it('compares the head ref version of specs.yaml, not the checkout, when --head is another branch', async () => {
    git(repo, 'checkout', '-q', '-B', 'feature', 'base');
    writeFile(repo, YAML, SPECS_YAML.replace('purpose: B', 'purpose: B2'));
    commitAll(repo, 'edit b on feature');
    git(repo, 'checkout', '-q', '-f', 'work'); // the checkout is back on the base: its specs.yaml still holds the old entry b
    const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
    const result = await computeImpact({ projectRoot: repo, base: 'base', head: 'feature', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.changedFiles).toEqual([{ path: YAML, status: 'M' }]);
    expect([result.affected, result.escalated]).toEqual([['b'], false]);
    // Positive control: a head ref that changes no entry selects nothing.
    git(repo, 'checkout', '-q', '-B', 'quiet', 'base');
    writeFile(repo, YAML, `# a note\n${SPECS_YAML}`);
    commitAll(repo, 'comment only on quiet');
    git(repo, 'checkout', '-q', '-f', 'work');
    const quiet = await computeImpact({ projectRoot: repo, base: 'base', head: 'quiet', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect([quiet.affected, quiet.escalated]).toEqual([[], false]);
  });

  it('selects every id of a YAML spec file the change adds', async () => {
    writeFile(repo, MORE, MORE_YML);
    expect(await run()).toMatchObject({ affected: ['d', 'e'], escalated: false, reason: { d: [MORE], e: [MORE] }, warnings: [] });
  });

  it('selects only the changed entry of an added file once it is in the merge base (control for the added-file rule)', async () => {
    writeFile(repo, MORE, MORE_YML);
    commitAll(repo, 'add more.yml');
    git(repo, 'tag', '-f', 'base2');
    writeFile(repo, MORE, MORE_YML.replace('purpose: E', 'purpose: E2'));
    const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
    const result = await computeImpact({ projectRoot: repo, base: 'base2', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect([result.affected, result.warnings]).toEqual([['e'], []]);
  });

  it('selects every id, without a warning, of a YAML spec file committed after the base and then edited', async () => {
    writeFile(repo, MORE, MORE_YML);
    commitAll(repo, 'add more.yml');
    writeFile(repo, MORE, MORE_YML.replace('purpose: E', 'purpose: E2'));
    const result = await run();
    expect(result.changedFiles).toEqual([{ path: MORE, status: 'M' }]);
    expect([result.affected, result.warnings]).toEqual([['d', 'e'], []]);
  });

  it('selects every id of a renamed YAML spec file', async () => {
    git(repo, 'mv', YAML, `${SPECS_DIR}/shop.yaml`);
    expect((await run()).affected).toEqual(['a', 'b']);
  });

  it('selects every id of the file, with a warning, when the base version is not valid YAML', async () => {
    // The base commit holds a broken file; the checkout fixes it.
    writeFile(repo, YAML, 'a: [\n');
    commitAll(repo, 'break specs.yaml');
    git(repo, 'tag', '-f', 'broken');
    writeFile(repo, YAML, SPECS_YAML);
    const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
    const result = await computeImpact({ projectRoot: repo, base: 'broken', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.affected).toEqual(['a', 'b']);
    expect(result.escalated).toBe(false);
    expect(result.warnings).toEqual([`${YAML}: cannot compare with the base version (it is not a valid specs file); selecting every spec in it`]);
  });

  it('selects every id of the file, with a warning, when the checkout file cannot be read', async () => {
    const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
    removeFile(repo, YAML);
    symlinkSync('missing-target.yaml', join(repo, YAML)); // a dangling link: git sees a type change, reading it fails
    const result = await computeImpact({ projectRoot: repo, base: 'base', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect(result.changedFiles).toEqual([{ path: YAML, status: 'M' }]);
    expect(result.affected).toEqual(['a', 'b']);
    expect(result.warnings).toEqual([`${YAML}: cannot compare with the base version (the file cannot be read); selecting every spec in it`]);
  });

  it('ignores a deleted YAML spec file', async () => {
    removeFile(repo, YAML);
    const result = await computeImpact({ projectRoot: repo, base: 'base', framework: 'generic', specs: [], specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect([result.ignoredFiles, result.affected, result.escalated]).toEqual([[YAML], [], false]);
  });

  it('selects only the entry of the file whose id was loaded, in a folder with two YAML files', async () => {
    writeFile(repo, MORE, MORE_YML);
    commitAll(repo, 'add more.yml');
    git(repo, 'tag', '-f', 'base2');
    writeFile(repo, YAML, SPECS_YAML.replace('purpose: A', 'purpose: A2'));
    writeFile(repo, MORE, MORE_YML.replace('purpose: D', 'purpose: D2'));
    const loaded = await loadSpecs(join(repo, SPECS_DIR), repo);
    const result = await computeImpact({ projectRoot: repo, base: 'base2', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect([result.affected, result.reason]).toEqual([['a', 'd'], { a: [YAML], d: [MORE] }]);
  });

  it('still selects the spec of a changed .md file (control)', async () => {
    writeFile(repo, `${SPECS_DIR}/c.md`, `${C_MD}\nA changed line.\n`);
    expect(await run()).toMatchObject({ affected: ['c'], escalated: false, reason: { c: [`${SPECS_DIR}/c.md`] } });
  });

  it('warns and selects nothing for a changed YAML file that no spec was loaded from', async () => {
    writeFile(repo, MORE, '# nothing yet\n');
    const result = await run();
    expect([result.affected, result.escalated]).toEqual([[], false]);
    expect(result.warnings).toEqual([`${MORE}: changed spec file is not among the loaded specs (it may not parse), so it selects nothing`]);
  });
});

describe('computeImpact with a YAML spec file in a monorepo project', () => {
  let mono: string;
  let web: string;

  beforeAll(() => {
    mono = makeTempDir('sj-spec-yaml-mono-');
    web = join(mono, 'apps/web');
    writeFile(web, YAML, SPECS_YAML);
    writeFile(web, 'package.json', '{"name":"web"}\n');
    initRepo(mono);
    commitAll(mono, 'base');
    git(mono, 'tag', 'base');
  });

  beforeEach(() => {
    git(mono, 'checkout', '-q', '-f', '-B', 'work', 'base');
    git(mono, 'clean', '-fdq');
  });

  it('compares the file at its repository-relative path in the merge base', async () => {
    writeFile(web, YAML, SPECS_YAML.replace('purpose: B', 'purpose: B2'));
    const loaded = await loadSpecs(join(web, SPECS_DIR), web);
    const result = await computeImpact({ projectRoot: web, base: 'base', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect([result.affected, result.reason, result.warnings]).toEqual([['b'], { b: [YAML] }, []]);
  });

  it('selects every id of a YAML spec file moved within the specs folder, without escalating', async () => {
    moveFile(web, YAML, `${SPECS_DIR}/shop.yaml`);
    const loaded = await loadSpecs(join(web, SPECS_DIR), web);
    const result = await computeImpact({ projectRoot: web, base: 'base', framework: 'generic', specs: loaded.specs, specsDir: SPECS_DIR, cacheDir: CACHE_DIR });
    expect([result.affected, result.escalated]).toEqual([['a', 'b'], false]);
  });
});
