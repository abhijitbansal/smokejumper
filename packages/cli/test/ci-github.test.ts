// What `smokejumper ci` tells the job on GitHub (D680): the outputs of the step, and the page of the job.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { writeGitHubFiles, writeGitHubFolders, type CiRunResult } from '../src/ci/github';
import { jobExit, worstExit } from '../src/commands/ci';

let workspace: string;
let env: Record<string, string>;
beforeEach(async () => {
  workspace = await makeTempDir('sj-ci-github-');
  env = { GITHUB_WORKSPACE: workspace, GITHUB_OUTPUT: join(workspace, 'output.txt'), GITHUB_STEP_SUMMARY: join(workspace, 'page.md') };
});

async function runOf(mode: CiRunResult['mode'], id: string, summary: string): Promise<CiRunResult> {
  const dir = join(workspace, 'web/.smokejumper/runs', id);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'summary.md'), summary);
  return { mode, id, dir, report: join(dir, 'report.json'), exitCode: 1, signedIn: false };
}

const outputs = async (): Promise<Record<string, string>> =>
  Object.fromEntries((await readFile(env.GITHUB_OUTPUT as string, 'utf8')).trimEnd().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

describe('worstExit', () => {
  it.each([
    [[0], 0],
    [[0, 3], 3],
    [[3, 1], 1],
    [[1, 2], 2],
    [[3, 2], 2],
    [[], 2],
    [[7], 2],
  ])('of %j is %i', (codes, worst) => {
    expect(worstExit(codes)).toBe(worst);
  });
});

describe('jobExit', () => {
  it.each([
    [0, true, 0], [1, true, 1], [2, true, 2], [3, true, 3],
    [0, false, 0], [1, false, 0], [2, false, 2], [3, false, 0],
  ] as const)('of the verdict %i with the gate %s is %i', (verdict, gate, code) => {
    expect(jobExit(verdict, gate, true)).toBe(code);
  });

  // report only is about findings: a job that looked at no page is never green
  it.each([
    [0, false, 0], [1, false, 2], [2, false, 2], [3, false, 2],
    [1, true, 1], [3, true, 3],
  ] as const)('of the verdict %i with the gate %s is %i when a run checked no page', (verdict, gate, code) => {
    expect(jobExit(verdict, gate, false)).toBe(code);
  });
});

describe('writeGitHubFiles', () => {
  // the Action uploads no run that used a login, so each run has to be told apart
  it.each([
    [false, false, 'none'],
    [true, false, 'specs'],
    [false, true, 'crawl'],
    [true, true, 'both'],
  ])('says which run used a sign-in: specs %s, crawl %s', async (specs, crawl, expected) => {
    const runs = [{ ...(await runOf('run', 'a', 's')), signedIn: specs }, { ...(await runOf('crawl', 'b', 's')), signedIn: crawl }];
    await writeGitHubFiles({ exitCode: 0, verdict: 0, test: 'both', runs }, env);
    expect((await outputs())['signed-in']).toBe(expected);
  });

  it('says nothing of a sign-in when no run wrote a report', async () => {
    await writeGitHubFiles({ exitCode: 2, verdict: 2, test: 'crawl', runs: [] }, env);
    expect(await outputs()).not.toHaveProperty('signed-in');
  });

  it('does not name the crawl as the run of the job when the specs were to run too and wrote no report', async () => {
    const crawl = await runOf('crawl', '20261231-def', 'crawl');

    await writeGitHubFiles({ exitCode: 2, verdict: 2, test: 'both', runs: [crawl] }, env);

    expect(await outputs()).toEqual({
      'exit-code': '2', verdict: '2', 'artifact-name': 'smokejumper-20261231-def',
      'crawl-run-id': '20261231-def', 'crawl-report': crawl.report, 'crawl-run-path': 'web/.smokejumper/runs/20261231-def',
      missing: 'specs', 'signed-in': 'none',
    });
  });

  it('names a crawl as the run of the job when only a crawl was asked for', async () => {
    // the id of a run that carries the name of its computer
    const id = '20261219-221500-runner-7-a1b2';
    await writeGitHubFiles({ exitCode: 0, verdict: 0, test: 'crawl', runs: [await runOf('crawl', id, '')] }, env);

    expect(await outputs()).toMatchObject({ 'run-id': id, 'artifact-name': `smokejumper-${id}`, 'run-path': `web/.smokejumper/runs/${id}` });
    expect(await outputs()).not.toHaveProperty('crawl-run-id');
  });

  it('writes no output when the page of the job cannot be written, so the two never disagree', async () => {
    const run = await runOf('run', 'a', 'specs');
    await expect(writeGitHubFiles({ exitCode: 0, verdict: 0, test: 'specs', runs: [run] }, { ...env, GITHUB_STEP_SUMMARY: join(workspace, 'no/page.md') })).rejects.toThrow('ENOENT');
    expect(existsSync(env.GITHUB_OUTPUT as string)).toBe(false);
  });

  it('names both runs, the first as the run of the job, with folders relative to the workspace', async () => {
    const specs = await runOf('run', 'pr-4/20261231-abc', 'specs');
    const crawl = await runOf('crawl', '20261231-def', 'crawl');

    await writeGitHubFiles({ exitCode: 0, verdict: 1, test: 'both', runs: [specs, crawl] }, env);

    expect(await outputs()).toEqual({
      'exit-code': '0',
      verdict: '1',
      'run-id': 'pr-4/20261231-abc',
      report: specs.report,
      'artifact-name': 'smokejumper-pr-4-20261231-abc',
      'run-path': 'web/.smokejumper/runs/pr-4/20261231-abc',
      'crawl-run-id': '20261231-def',
      'crawl-report': crawl.report,
      'crawl-run-path': 'web/.smokejumper/runs/20261231-def',
      'signed-in': 'none',
    });
  });

  it('names no run when none wrote a report', async () => {
    await writeGitHubFiles({ exitCode: 2, verdict: 2, test: 'both', runs: [] }, env);

    expect(await outputs()).toEqual({ 'exit-code': '2', verdict: '2' });
    expect(existsSync(env.GITHUB_STEP_SUMMARY as string)).toBe(false);
  });

  it('adds the summary of each run to the page of the job under a heading of its own, and keeps what is there', async () => {
    await writeFile(env.GITHUB_STEP_SUMMARY as string, 'an earlier step\n');

    await writeGitHubFiles({ exitCode: 1, verdict: 1, test: 'both', runs: [await runOf('run', 'a', '## PASS\n'), await runOf('crawl', 'b', '## FAIL')] }, env);

    expect(await readFile(env.GITHUB_STEP_SUMMARY as string, 'utf8')).toBe('an earlier step\n# Specs\n\n## PASS\n\n# Crawl\n\n## FAIL\n\n');
  });

  it.each([
    ['crawl', 'run', '# Specs\n\n## PASS\n\n# Crawl\n\nNo result: '],
    ['specs', 'crawl', '# Specs\n\nNo result: '],
  ] as const)('says on the page of the job, and to the comment, that the %s of two runs wrote no report', async (missing, mode, start) => {
    await writeGitHubFiles({ exitCode: 2, verdict: 2, test: 'both', runs: [await runOf(mode, 'a', '## PASS\n')] }, env);

    const text = await readFile(env.GITHUB_STEP_SUMMARY as string, 'utf8');
    expect(text.startsWith(start)).toBe(true);
    expect(text.match(/^# .*$/gm)).toEqual(['# Specs', '# Crawl']);
    expect((await outputs()).missing).toBe(missing);
  });

  it('adds no heading to the summary of a single run', async () => {
    await writeGitHubFiles({ exitCode: 0, verdict: 0, test: 'crawl', runs: [await runOf('crawl', 'b', '## PASS\n')] }, env);

    expect(await readFile(env.GITHUB_STEP_SUMMARY as string, 'utf8')).toBe('## PASS\n\n');
  });

  it.each(['\n', '\r'])('refuses a value with a line break (%j) and writes none of the outputs', async (end) => {
    const run = { ...(await runOf('run', 'a', '')), id: `a${end}exit-code=0` };

    await expect(writeGitHubFiles({ exitCode: 1, verdict: 1, test: 'both', runs: [run] }, env)).rejects.toThrow('the output run-id of the job holds a line break');

    expect(existsSync(env.GITHUB_OUTPUT as string)).toBe(false);
  });

  it('writes nothing where GitHub names no file', async () => {
    await writeGitHubFiles({ exitCode: 1, verdict: 1, test: 'both', runs: [await runOf('run', 'a', 'specs')] }, { GITHUB_WORKSPACE: workspace, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '' });

    expect(existsSync(env.GITHUB_OUTPUT as string)).toBe(false);
    expect(existsSync(env.GITHUB_STEP_SUMMARY as string)).toBe(false);
  });
});

describe('writeGitHubFolders', () => {
  it('writes the folders that a job caches and uploads, relative to the workspace', async () => {
    await writeGitHubFolders({ specs: join(workspace, 'web/specs'), cache: join(workspace, '..cache'), runs: workspace }, env);

    expect(await outputs()).toEqual({ 'specs-path': 'web/specs', 'cache-path': '..cache', 'runs-path': '.' });
  });

  it('refuses a folder outside the workspace', async () => {
    const outside = `${workspace}-other/runs`;

    await expect(writeGitHubFolders({ specs: workspace, cache: workspace, runs: outside }, env)).rejects.toThrow(`${outside} is outside the workspace of the job`);
  });

  // the Action saves cache.dir, and a pull request from a fork can restore what the default branch saved
  it.each([
    ['the runs', '.smokejumper', '.smokejumper/runs', '.auth/user.json', /^cache\.dir \(.*\.smokejumper\) holds the runs \(.*\.smokejumper\/runs\), and the job keeps it in the cache of the repository/],
    ['the runs, in the same folder', 'out', 'out', '.auth/user.json', /^cache\.dir \(.*out\) holds the runs/],
    ['a saved sign-in', '.smokejumper/cache', '.smokejumper/runs', '.smokejumper/cache/user.json', /^cache\.dir \(.*cache\) holds the saved sign-in user \(.*user\.json\)/],
  ])('refuses a cache folder that holds %s', async (_what, cache, runs, state, message) => {
    const folders = { specs: join(workspace, 'specs'), cache: join(workspace, cache), runs: join(workspace, runs) };

    await expect(writeGitHubFolders(folders, env, [{ name: 'user', path: join(workspace, state) }])).rejects.toThrow(message);
  });

  it('takes a cache folder beside them, also when its name begins the same', async () => {
    await writeGitHubFolders({ specs: workspace, cache: join(workspace, '.sj/run'), runs: join(workspace, '.sj/runs') }, env, [{ name: 'user', path: join(workspace, '.sj/user.json') }]);

    expect((await outputs())['cache-path']).toBe('.sj/run');
  });
});
