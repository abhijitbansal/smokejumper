// A git that does not finish (M-2 of the v0.3 final security review). A repository config that arrives in a tarball can name a FIFO
// as `include.path`; git then blocks in open(2) for ever. Every git of this package ends after GIT_LIMITS.timeoutMs, and the
// ending is a GitError with no exit code (which escalates) or, for the file listing, the folder walk. Real git; POSIX only (mkfifo).
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseSpec } from '@smokejumper/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { collectChanges, getChangedFiles, GIT_LIMITS, GitError } from '../src/git';
import { listProjectFiles } from '../src/graph';
import { computeImpact } from '../src/impact';
import { commitAll, git, initRepo, makeTempDir, removeTempDirs, scrubGitEnv, writeFile } from './helpers';

scrubGitEnv();

const POSIX = process.platform !== 'win32';
const FIRST_LIMITS = { ...GIT_LIMITS };

afterEach(() => {
  Object.assign(GIT_LIMITS, FIRST_LIMITS);
  removeTempDirs();
});

/** A committed repository (a tracked file, an ignored file) with a work-tree edit. Not yet blocked. */
function repo(): string {
  const dir = makeTempDir('sj-impact-timeout-');
  initRepo(dir);
  writeFile(dir, '.gitignore', 'ignored.txt\n');
  writeFile(dir, 'a.txt', 'one\n');
  commitAll(dir, 'base');
  writeFile(dir, 'ignored.txt', 'x\n');
  writeFile(dir, 'a.txt', 'edited\n');
  return dir;
}

/**
 * After the last plain `git` call of the arrangement: its config includes a FIFO that nobody writes to, so any git there blocks.
 * Only a blocked row lowers the time limit (a git that does answer, under load, must never meet it).
 */
function block(dir: string): void {
  GIT_LIMITS.timeoutMs = 1000;
  const fifo = join(makeTempDir('sj-impact-fifo-'), 'blocker');
  execFileSync('mkfifo', [fifo]);
  git(dir, 'config', 'include.path', fifo);
}

describe.skipIf(!POSIX)('a git that does not finish', () => {
  it('is what a plain `git diff HEAD` meets in a repository whose config includes a FIFO (control for the rows below)', () => {
    const dir = repo();
    block(dir);

    let failure: NodeJS.ErrnoException | undefined;
    try {
      execFileSync('git', ['diff', '--name-status', 'HEAD'], { cwd: dir, timeout: 1000, killSignal: 'SIGKILL', stdio: 'ignore' });
    } catch (error) {
      failure = error as NodeJS.ErrnoException;
    }
    expect(failure?.code).toBe('ETIMEDOUT');
  });

  it('ends the changed-file list with a git error that has no exit code and says it did not finish', async () => {
    const dir = repo();
    block(dir);

    const failure = await getChangedFiles(dir, 'HEAD').catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(GitError);
    expect(failure).toMatchObject({ exitCode: null });
    expect((failure as GitError).message).toContain('did not finish within 1 s');
  });

  it('ends the changed-file set of all its calls at once (up to four run together)', async () => {
    const dir = repo();
    block(dir);

    await expect(collectChanges(dir, 'HEAD', { workingTree: true })).rejects.toMatchObject({ name: 'GitError', exitCode: null });
  });

  it('turns the file listing into the folder walk, which also lists the ignored file', () => {
    const dir = repo();
    // control: git answers, and leaves the ignored file out
    expect(listProjectFiles(dir)).toEqual(['.gitignore', 'a.txt']);
    block(dir);

    expect(listProjectFiles(dir)).toEqual(['.gitignore', 'a.txt', 'ignored.txt']);
  });

  it('makes impact escalate to every spec, naming the git error', async () => {
    const dir = repo();
    block(dir);
    const { spec } = parseSpec('---\nroute: /\npurpose: Test.\nstatus: approved\n---\n', join(dir, 'smokejumper', 'specs', 'home.md'), dir);

    const result = await computeImpact({ projectRoot: dir, base: 'HEAD', specs: [spec], framework: 'generic', specsDir: 'smokejumper/specs', cacheDir: '.smokejumper/cache' });

    expect(result.escalated).toBe(true);
    expect(result.affected).toEqual(['home']);
    expect(result.escalations).toHaveLength(1);
    expect(result.escalations[0]).toMatchObject({ rule: 'git-error' });
    expect(result.escalations[0]?.detail).toContain('did not finish within 1 s');
  });
});

describe('the bounds of a git call', () => {
  it('are 30 s and 64 MiB', () => {
    expect(FIRST_LIMITS).toEqual({ timeoutMs: 30_000, maxBuffer: 64 * 1024 * 1024 });
  });

  it.skipIf(!POSIX)('end a listing bigger than maxBuffer with a git error, not a crash of the process', async () => {
    const dir = repo();
    GIT_LIMITS.maxBuffer = 2; // the edit alone is 8 bytes of `git diff --name-status -z`

    const failure = await getChangedFiles(dir, 'HEAD').catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(GitError);
    expect(failure).toMatchObject({ exitCode: null });
    expect((failure as GitError).message).toContain('its output is longer than');
    expect((failure as GitError).message).not.toContain('did not finish');
  });
});
