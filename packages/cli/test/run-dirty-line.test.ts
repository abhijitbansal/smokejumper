// The line a run prints about its work tree, and the count report.json keeps, through `buildRunReport` on a real repository
// (D346 (6); security re-review 4, R4-B3 and R4-B4). Nothing is run: `--changed` affected no spec, so no browser starts, and the
// stderr is what the command prints. POSIX only: the temp repositories use `/` paths in `.gitattributes`.
import { readFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ReportSchema } from '@smokejumper/core';
import { resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { buildRunReport } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
import { richReport } from './report-fixture';

scrubGitEnv();

const EDIT = 'edited, and longer\n';

/**
 * A repository on `main` that holds `a.bin` and `b.txt`, with `*.bin filter=lfs` in `.gitattributes` when `lfs` is set (no driver
 * is defined: git-lfs need not be installed for the attribute to name it), and then `edits` written to the work tree.
 */
async function repoWith(lfs: boolean, edits: string[]): Promise<string> {
  const repo = await realpath(await makeTempDir('sj-dirty-line-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFiles(repo, { 'a.bin': 'hello\n', 'b.txt': 'one\n', ...(lfs ? { '.gitattributes': '*.bin filter=lfs\n' } : {}) });
  commitAll(repo, 'base');
  writeFiles(repo, Object.fromEntries(edits.map((file) => [file, EDIT])));
  return repo;
}

/** `buildRunReport` in `repo` with nothing to run: its stderr, and `run.git` as report.json on disk holds it. */
async function runIn(repo: string, quiet = false): Promise<{ stderr: string; git: unknown }> {
  const home = await realpath(await makeTempDir('sj-dirty-line-home-'));
  const f = fakeIo(repo, { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home });
  const config = resolveConfig({ baseURL: 'http://localhost:3000' }, repo, null);
  const impact = { ...richReport().impact!, affected: [], reason: {}, newRoutes: [], warnings: [] };
  const { runDir } = await buildRunReport(
    {
      io: f.io, opts: quiet ? { quiet: true } : {}, config, mode: 'run', baseURL: config.baseURL, reachableURL: config.baseURL, specs: [], targets: [],
      changed: { base: 'main', impact },
    },
    { useBaseline: false },
  );
  const onDisk = ReportSchema.parse(JSON.parse(readFileSync(join(runDir, 'report.json'), 'utf8')));
  return { stderr: f.stderr(), git: onDisk.run.git };
}

const head = (repo: string): string => git(repo, 'rev-parse', 'HEAD').trim();

describe.skipIf(process.platform === 'win32')('the dirty line of a run, and run.git.notCompared in report.json', () => {
  it('lfs only: says the lfs file was not compared and that the report does not say whether the tree is dirty; the report keeps the count', async () => {
    const repo = await repoWith(true, ['a.bin']);

    const { stderr, git: recorded } = await runIn(repo);

    expect(stderr).toBe('warning: 1 file uses git-lfs (filter=lfs) and was not compared; the report does not say whether the work tree is dirty\n');
    expect(recorded).toEqual({ commit: head(repo), branch: 'main', dirty: null, changedFiles: null, notCompared: 1 });
  });

  it('mixed: says how many files are not committed and how many lfs files were not compared; the report keeps both counts', async () => {
    const repo = await repoWith(true, ['a.bin', 'b.txt']);

    const { stderr, git: recorded } = await runIn(repo);

    expect(stderr).toBe('warning: 1 file is not committed; the report is marked dirty; 1 file uses git-lfs (filter=lfs) and was not compared\n');
    // v0.4: the names beside the count; the lfs file is in neither
    expect(recorded).toEqual({ commit: head(repo), branch: 'main', dirty: true, changedFiles: 1, notCompared: 1, files: [{ status: ' M', path: 'b.txt' }] });
  });

  it('control: the same edits with no .gitattributes give the plain line, and the report has no notCompared', async () => {
    const repo = await repoWith(false, ['a.bin', 'b.txt']);

    const { stderr, git: recorded } = await runIn(repo);

    expect(stderr).toBe('warning: 2 files are not committed; the report is marked dirty\n');
    expect(recorded).toEqual({
      commit: head(repo), branch: 'main', dirty: true, changedFiles: 2,
      files: [{ status: ' M', path: 'a.bin' }, { status: ' M', path: 'b.txt' }],
    });
  });

  it('--quiet prints no line, and the report still says how many lfs files were not compared', async () => {
    const repo = await repoWith(true, ['a.bin', 'b.txt']);

    const { stderr, git: recorded } = await runIn(repo, true);

    expect(stderr).toBe('');
    expect(recorded).toEqual({ commit: head(repo), branch: 'main', dirty: true, changedFiles: 1, notCompared: 1, files: [{ status: ' M', path: 'b.txt' }] });
  });
});
