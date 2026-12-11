import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getChangedFiles, GitError } from '../src/index';
import {
  commitAll,
  git,
  initRepo,
  makeTempDir,
  moveFile,
  removeFile,
  removeTempDirs,
  scrubGitEnv,
  writeFile,
  writeFiles,
} from './helpers';

// Enough lines that git's rename detection pairs the old and new names.
const LONG = Array.from({ length: 30 }, (_, i) => `export const line${i} = ${i};`).join('\n') + '\n';

let repo: string;

beforeAll(() => {
  scrubGitEnv();
  repo = makeTempDir('sj-changed-');
  initRepo(repo);
  writeFiles(repo, {
    'src/a.ts': 'export const a = 1;\n',
    'src/b.ts': 'export const b = 1;\n',
    'src/old-name.ts': LONG,
    'with space/file one.ts': 'export const one = 1;\n',
    'docs/guide.md': '# Guide\n',
  });
  commitAll(repo, 'base');
  git(repo, 'tag', 'base');
});

afterAll(() => removeTempDirs());

// Each test starts from the base commit on a fresh branch with a clean working tree.
let branch = 0;
beforeEach(() => {
  git(repo, 'checkout', '-q', '-f', '-B', `case-${++branch}`, 'base');
  git(repo, 'clean', '-fdq');
});

describe('getChangedFiles', () => {
  it('lists committed changes on a branch against the base', async () => {
    writeFile(repo, 'src/a.ts', 'export const a = 2;\n');
    writeFile(repo, 'src/c.ts', 'export const c = 1;\n');
    removeFile(repo, 'src/b.ts');
    commitAll(repo, 'change');
    expect(await getChangedFiles(repo, 'base')).toEqual([
      { path: 'src/a.ts', status: 'M' },
      { path: 'src/b.ts', status: 'D' },
      { path: 'src/c.ts', status: 'A' },
    ]);
  });

  it('returns nothing when the branch has no changes', async () => {
    expect(await getChangedFiles(repo, 'base')).toEqual([]);
  });

  it('turns a rename into D old + A new', async () => {
    moveFile(repo, 'src/old-name.ts', 'src/new-name.ts');
    commitAll(repo, 'rename');
    const raw = git(repo, 'diff', '--name-status', '-M', 'base...HEAD');
    expect(raw).toMatch(/^R\d+/); // git really saw a rename, so the D + A pair comes from the R line
    expect(await getChangedFiles(repo, 'base')).toEqual([
      { path: 'src/new-name.ts', status: 'A' },
      { path: 'src/old-name.ts', status: 'D' },
    ]);
  });

  it('keeps file names with spaces and non-ASCII characters intact (-z parsing)', async () => {
    writeFile(repo, 'a b/ü.tsx', 'export const u = 1;\n');
    writeFile(repo, 'with space/file one.ts', 'export const one = 2;\n');
    commitAll(repo, 'unicode');
    writeFile(repo, 'x y/ñandú "quoted".ts', 'export const n = 1;\n');
    expect(await getChangedFiles(repo, 'base')).toEqual([
      { path: 'a b/ü.tsx', status: 'A' },
      { path: 'with space/file one.ts', status: 'M' },
      { path: 'x y/ñandú "quoted".ts', status: 'A' },
    ]);
  });

  it('includes staged, unstaged and untracked files by default', async () => {
    writeFile(repo, 'src/a.ts', 'export const a = 3;\n'); // unstaged edit
    writeFile(repo, 'src/b.ts', 'export const b = 3;\n');
    git(repo, 'add', 'src/b.ts'); // staged edit
    writeFile(repo, 'src/staged-new.ts', 'export const s = 1;\n');
    git(repo, 'add', 'src/staged-new.ts'); // staged new file
    writeFile(repo, 'src/untracked.ts', 'export const u = 1;\n'); // untracked
    removeFile(repo, 'with space/file one.ts'); // unstaged deletion
    expect(await getChangedFiles(repo, 'base')).toEqual([
      { path: 'src/a.ts', status: 'M' },
      { path: 'src/b.ts', status: 'M' },
      { path: 'src/staged-new.ts', status: 'A' },
      { path: 'src/untracked.ts', status: 'A' },
      { path: 'with space/file one.ts', status: 'D' },
    ]);
  });

  it('excludes uncommitted changes with workingTree: false', async () => {
    writeFile(repo, 'src/c.ts', 'export const c = 1;\n');
    commitAll(repo, 'committed');
    writeFile(repo, 'src/a.ts', 'export const a = 4;\n');
    writeFile(repo, 'src/untracked.ts', 'export const u = 1;\n');
    writeFile(repo, 'src/b.ts', 'export const b = 4;\n');
    git(repo, 'add', 'src/b.ts');
    expect(await getChangedFiles(repo, 'base', { workingTree: false })).toEqual([{ path: 'src/c.ts', status: 'A' }]);
  });

  it('skips files ignored by .gitignore', async () => {
    writeFile(repo, '.gitignore', 'build/\n');
    commitAll(repo, 'ignore build');
    writeFile(repo, 'build/out.js', 'x\n');
    expect(await getChangedFiles(repo, 'base')).toEqual([{ path: '.gitignore', status: 'A' }]);
  });

  it('reports a file deleted in a commit and re-created in the working tree as M', async () => {
    removeFile(repo, 'src/a.ts');
    commitAll(repo, 'delete a');
    writeFile(repo, 'src/a.ts', 'export const a = 5;\n');
    expect(await getChangedFiles(repo, 'base')).toEqual([{ path: 'src/a.ts', status: 'M' }]);
  });

  it('compares against head when one is given', async () => {
    writeFile(repo, 'src/c.ts', 'export const c = 1;\n');
    commitAll(repo, 'on the feature branch');
    const feature = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
    git(repo, 'checkout', '-q', 'base');
    expect(await getChangedFiles(repo, 'base', { head: feature, workingTree: false })).toEqual([
      { path: 'src/c.ts', status: 'A' },
    ]);
  });

  it('skips the working tree by default when head is a ref other than HEAD; an explicit workingTree wins', async () => {
    writeFile(repo, 'src/c.ts', 'export const c = 1;\n');
    commitAll(repo, 'committed');
    const branch = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
    writeFile(repo, 'src/a.ts', 'export const a = 7;\n'); // unstaged edit
    writeFile(repo, 'src/untracked.ts', 'export const u = 1;\n'); // untracked
    const committedOnly = [{ path: 'src/c.ts', status: 'A' }];
    const withWorkingTree = [
      { path: 'src/a.ts', status: 'M' },
      { path: 'src/c.ts', status: 'A' },
      { path: 'src/untracked.ts', status: 'A' },
    ];
    expect(await getChangedFiles(repo, 'base', { head: branch })).toEqual(committedOnly);
    expect(await getChangedFiles(repo, 'base', { head: branch, workingTree: true })).toEqual(withWorkingTree);
    expect(await getChangedFiles(repo, 'base', { head: 'HEAD' })).toEqual(withWorkingTree);
    expect(await getChangedFiles(repo, 'base')).toEqual(withWorkingTree);
    expect(await getChangedFiles(repo, 'base', { head: 'HEAD', workingTree: false })).toEqual(committedOnly);
  });

  it('reports paths relative to the repository root when run from a subdirectory', async () => {
    writeFile(repo, 'src/a.ts', 'export const a = 6;\n');
    commitAll(repo, 'edit');
    writeFile(repo, 'docs/new.md', '# New\n');
    expect(await getChangedFiles(join(repo, 'src'), 'base')).toEqual([
      { path: 'docs/new.md', status: 'A' },
      { path: 'src/a.ts', status: 'M' },
    ]);
  });

  it('throws GitError carrying git stderr for an unknown base', async () => {
    const error = await getChangedFiles(repo, 'no-such-base').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).message).toMatch(/^git diff --name-status -M no-such-base\.\.\.HEAD failed \(exit 128\): fatal: /);
    expect((error as GitError).stderr).toMatch(/bad revision|unknown revision/);
    expect((error as GitError).exitCode).toBe(128);
  });

  it('treats a base that looks like an option as a revision, never as an option', async () => {
    const target = join(repo, 'pwned.txt');
    const error = await getChangedFiles(repo, `--output=${target}`).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitError);
    expect(existsSync(target)).toBe(false);
  });

  it('throws GitError outside a git repository', async () => {
    const plain = makeTempDir('sj-not-a-repo-');
    await expect(getChangedFiles(plain, 'HEAD')).rejects.toBeInstanceOf(GitError);
  });

  it('throws GitError in a shallow clone whose history does not reach the merge base', async () => {
    git(repo, 'checkout', '-q', '-B', 'side', 'base');
    writeFile(repo, 'src/side.ts', 'export const s = 1;\n');
    commitAll(repo, 'side');
    git(repo, 'checkout', '-q', '-B', 'main', 'base');
    writeFile(repo, 'src/main.ts', 'export const m = 1;\n');
    commitAll(repo, 'main');
    const clone = join(makeTempDir('sj-shallow-'), 'clone');
    git(repo, 'clone', '-q', '--depth', '1', '--no-single-branch', `file://${repo}`, clone);
    expect(git(clone, 'rev-parse', '--is-shallow-repository').trim()).toBe('true');
    const error = await getChangedFiles(clone, 'origin/side').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).stderr).toContain('no merge base');
  });
});
