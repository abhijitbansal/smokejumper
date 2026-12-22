// The names of the uncommitted files that a run records beside their count (v0.4 design, section 3). They come from the one
// `status` call that already gives `changedFiles`, so the names, with the ones left out, add up to that count. Real git in temp
// folders. POSIX only for the cases that write names a Windows file system refuses.
import { mkdirSync, writeFileSync } from 'node:fs';
import { realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { MAX_GIT_FILES, type RunGit } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import { readRunGit, uncommittedFiles } from '../src/provenance/git';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';

scrubGitEnv();

let env: Record<string, string | undefined>;
beforeAll(async () => {
  const home = await realpath(await makeTempDir('sj-prov-files-home-'));
  env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home };
});

async function repoWith(files: Record<string, string> = {}): Promise<string> {
  const repo = await realpath(await makeTempDir('sj-prov-files-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFiles(repo, { 'tracked.txt': 'one\n', ...files });
  commitAll(repo, 'base');
  return repo;
}

async function gitOf(repo: string, ignore: string[] = []): Promise<RunGit> {
  const read = await readRunGit(repo, { env, ignore });
  if (read.git === null) throw new Error(`git was not read: ${read.reason}`);
  return read.git;
}

/** The pins of the contract: what is listed and what is counted as "more" cover every file of the count, once. */
function covered(g: RunGit): number {
  return (g.files?.length ?? 0) + (g.moreFiles ?? 0);
}

describe('run.git.files from the status call of readRunGit', () => {
  it('names a modified, a staged, a deleted and an untracked file with the two status characters, sorted by path', async () => {
    const repo = await repoWith({ 'b-deleted.txt': 'x\n', 'c-staged.txt': 'x\n' });
    writeFiles(repo, { 'tracked.txt': 'two\n', 'z-new.txt': 'new\n' });
    await rm(join(repo, 'b-deleted.txt'));
    writeFiles(repo, { 'c-staged.txt': 'changed\n' });
    git(repo, 'add', 'c-staged.txt');

    const g = await gitOf(repo);

    expect(g.files).toEqual([
      { status: ' D', path: 'b-deleted.txt' },
      { status: 'M ', path: 'c-staged.txt' },
      { status: ' M', path: 'tracked.txt' },
      { status: '??', path: 'z-new.txt' },
    ]);
    expect(g.changedFiles).toBe(4);
    expect(g).not.toHaveProperty('moreFiles');
  });

  it('sorts by the code units of the path, so a capital letter comes before a small one whatever the locale', async () => {
    const repo = await repoWith();
    writeFiles(repo, { 'a.txt': '1', 'B.txt': '1', 'a/b.txt': '1', 'a-b.txt': '1' });

    const g = await gitOf(repo);

    // `a/` is the untracked folder as one entry; '-' (45) comes before '.' (46) and '/' (47)
    expect(g.files?.map((f) => f.path)).toEqual(['B.txt', 'a-b.txt', 'a.txt', 'a/']);
  });

  it('lists a tree with no uncommitted file with no files key, so a clean tree and a report of 0.3 read alike', async () => {
    const repo = await repoWith();

    const g = await gitOf(repo);

    expect(g).toEqual({ commit: git(repo, 'rev-parse', 'HEAD').trim(), branch: 'main', dirty: false, changedFiles: 0 });
  });

  it('keeps the first 30 by path and counts the rest in moreFiles, which together are the changed files', async () => {
    const repo = await repoWith();
    const names = Array.from({ length: 35 }, (_, i) => `f${String(i).padStart(2, '0')}.txt`);
    writeFiles(repo, Object.fromEntries(names.map((n) => [n, 'x'])));

    const g = await gitOf(repo);

    expect(g.files?.map((f) => f.path)).toEqual(names.slice(0, MAX_GIT_FILES));
    expect(g.moreFiles).toBe(5);
    expect(g.changedFiles).toBe(35);
    expect(covered(g)).toBe(g.changedFiles);
  });

  it('names exactly 30 files with no moreFiles key', async () => {
    const repo = await repoWith();
    writeFiles(repo, Object.fromEntries(Array.from({ length: MAX_GIT_FILES }, (_, i) => [`f${i}.txt`, 'x'])));

    const g = await gitOf(repo);

    expect(g.files).toHaveLength(MAX_GIT_FILES);
    expect(g).not.toHaveProperty('moreFiles');
  });

  it('leaves out the untracked files of the ignored paths and the git-lfs files, exactly as the count does', async () => {
    const repo = await repoWith({ 'a.bin': 'hello\n', '.gitattributes': '*.bin filter=lfs\n' });
    writeFiles(repo, { 'a.bin': 'edited, and longer\n', 'real.txt': 'x', '.smokejumper/runs/r1/report.json': '{}', '.smokejumper/cache/c.json': '{}' });

    const g = await gitOf(repo, ['.smokejumper/runs', '.smokejumper/cache']);

    expect(g.files).toEqual([{ status: '??', path: 'real.txt' }]);
    expect(g.changedFiles).toBe(1);
    expect(g.notCompared).toBe(1);
    expect(covered(g)).toBe(g.changedFiles);
  });

  it('names a tracked file that was edited inside an ignored path', async () => {
    const repo = await repoWith({ '.smokejumper/cache/c.json': '{}\n' });
    writeFiles(repo, { '.smokejumper/cache/c.json': '{"edited":true}\n' });

    const g = await gitOf(repo, ['.smokejumper/cache']);

    expect(g.files).toEqual([{ status: ' M', path: '.smokejumper/cache/c.json' }]);
    expect(covered(g)).toBe(g.changedFiles);
  });

  describe('a project in a folder of a larger repository (S8)', () => {
    it('names only the files under the folder it is run in, counts the others in moreFiles, and keeps the count of the whole repository', async () => {
      const repo = await repoWith({ 'web/app.ts': 'one\n', 'web/deep/x.ts': 'one\n' });
      writeFiles(repo, { 'web/app.ts': 'two\n', 'web/new.txt': 'n', 'web/deep/y.ts': 'n', 'layoff-plan-secret.txt': 's', 'other/notes.txt': 'o', 'webish.txt': 'w' });

      const read = await readRunGit(join(repo, 'web'), { env });

      const g = read.git as RunGit;
      expect(g.files).toEqual([
        { status: ' M', path: 'web/app.ts' },
        { status: '??', path: 'web/deep/y.ts' },
        { status: '??', path: 'web/new.txt' },
      ]);
      expect(g.moreFiles).toBe(3);
      expect(g.changedFiles).toBe(6);
      expect(g.dirty).toBe(true);
      expect(covered(g)).toBe(g.changedFiles);
      expect(JSON.stringify(g)).not.toContain('layoff-plan-secret');
    });

    it('names no file when every uncommitted file is outside the folder, and still counts them', async () => {
      const repo = await repoWith({ 'web/app.ts': 'one\n' });
      writeFiles(repo, { 'tax-return-private.pdf': 'x' });

      const g = (await readRunGit(join(repo, 'web'), { env })).git as RunGit;

      expect(g).toMatchObject({ dirty: true, changedFiles: 1, files: [], moreFiles: 1 });
    });

    it('names every file when it is run at the top of the repository, as before', async () => {
      const repo = await repoWith();
      writeFiles(repo, { 'a/one.txt': '1', 'b.txt': '2' });

      const g = await gitOf(repo);

      expect(g.files?.map((f) => f.path)).toEqual(['a/', 'b.txt']);
      expect(g).not.toHaveProperty('moreFiles');
    });
  });

  it('lists a staged rename as the deleted old name and the added new one: the two records of the count', async () => {
    const repo = await repoWith();
    git(repo, 'mv', 'tracked.txt', 'renamed.txt');

    const g = await gitOf(repo);

    expect(g.files).toEqual([
      { status: 'A ', path: 'renamed.txt' },
      { status: 'D ', path: 'tracked.txt' },
    ]);
    expect(g.changedFiles).toBe(2);
  });

  it('lists an untracked folder as one entry that ends in a slash, and counts it once', async () => {
    const repo = await repoWith();
    writeFiles(repo, { 'newdir/one.txt': '1', 'newdir/two.txt': '2' });

    const g = await gitOf(repo);

    expect(g.files).toEqual([{ status: '??', path: 'newdir/' }]);
    expect(g.changedFiles).toBe(1);
  });

  it.skipIf(process.platform === 'win32')('keeps a name with a newline, a double quote, a backslash and a space whole', async () => {
    const repo = await repoWith();
    const awkward = 'line\nbreak "quoted" back\\slash and space.txt';
    writeFileSync(join(repo, awkward), 'x');

    const g = await gitOf(repo);

    expect(g.files).toEqual([{ status: '??', path: awkward }]);
    expect(JSON.parse(JSON.stringify(g)).files[0].path).toBe(awkward);
  });

  it.skipIf(process.platform === 'win32')('keeps a path of 400 characters whole (cut later, by buildReport, after redaction)', async () => {
    const repo = await repoWith();
    const folders = ['d'.repeat(120), 'e'.repeat(120), 'f'.repeat(120)];
    const path = `${folders.join('/')}/${'g'.repeat(60)}.txt`;
    mkdirSync(join(repo, ...folders), { recursive: true });
    writeFileSync(join(repo, path), 'x');
    // an untracked folder is one entry, so the file is marked intent-to-add to be listed by its own path
    git(repo, 'add', '-N', path);

    const g = await gitOf(repo);

    expect(path.length).toBeGreaterThan(400);
    expect(g.files).toEqual([{ status: ' A', path }]);
  });

  // macOS refuses a name that is not UTF-8 (APFS), so the byte case runs where the file system takes it; the parser is also pinned below
  it.skipIf(process.platform === 'win32' || process.platform === 'darwin')('lists a name that is not UTF-8 with replacement characters, and the result stays valid JSON', async () => {
    const repo = await repoWith();
    writeFileSync(Buffer.concat([Buffer.from(`${repo}/bad-`), Buffer.from([0xff, 0xfe]), Buffer.from('.txt')]), 'x');

    const g = await gitOf(repo);

    expect(g.files).toEqual([{ status: '??', path: 'bad-\uFFFD\uFFFD.txt' }]);
    expect(JSON.parse(JSON.stringify(g))).toEqual(g);
  });
});

describe('uncommittedFiles (the records of status --porcelain=v1 -z)', () => {
  it('reads XY, a space and the path, and drops the files named lfs', () => {
    const out = uncommittedFiles([' M a.bin', ' M b.txt', '?? c.txt'], new Set(['a.bin']));

    expect(out).toEqual([
      { status: ' M', path: 'b.txt' },
      { status: '??', path: 'c.txt' },
    ]);
  });

  it('keeps a replacement character of a name that was not UTF-8, and a path that holds a space after a space', () => {
    const out = uncommittedFiles(['?? bad-\uFFFD.txt', '?? a b  c.txt'], new Set());

    expect(out.map((f) => f.path)).toEqual(['a b  c.txt', 'bad-\uFFFD.txt']);
  });

  it('only drops an lfs name from a work-tree-only record: a staged change of the same path stays', () => {
    const out = uncommittedFiles(['M  a.bin', ' M a.bin'], new Set(['a.bin']));

    expect(out).toEqual([{ status: 'M ', path: 'a.bin' }]);
  });
});
