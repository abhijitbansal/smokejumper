// The step that follows the Action in CI (D614): it passes only when the Action ended as that case expects and gave out what
// a later job would read. The fault case runs with continue-on-error, so this check is all that fails it.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { problemsOfAction } from '../scripts/ci-action-check.ts';
import { makeTempDir } from './helpers/tmp';

async function ended(over: Record<string, string> = {}, report: unknown = { run: { ci: { ai: 'off' } } }): Promise<Record<string, string>> {
  const dir = await makeTempDir('sj-ci-action-');
  const file = join(dir, 'report.json');
  await writeFile(file, typeof report === 'string' ? report : JSON.stringify(report));
  return {
    OUTCOME: 'failure',
    WANT_OUTCOME: 'failure',
    EXIT_CODE: '1',
    WANT_EXIT: '1',
    RUN_ID: 'ci/20261228-ab12',
    ARTIFACT_NAME: 'smokejumper-ci-20261228-ab12',
    REPORT: file,
    VERDICT: '1',
    WANT_VERDICT: '1',
    CRAWL_RUN_ID: '',
    WANT_CRAWL: 'false',
    RUNNER_TEMP: dir,
    WANT_OWN_CLI: 'false',
    CRAWL_REPORT: '',
    COMMENT: 'skipped',
    WANT_COMMENT: 'false',
    WANT_RUN: '',
    WANT_HELD: '',
    WANT_WITHHELD: '',
    ...over,
  };
}

describe('the check of an Action run', () => {
  // after a release npm has the version of this commit too: a registry that nobody asks would then test that one, and pass
  it.each([
    ['the packed build', 'http://127.0.0.1:4999/smokejumper/-/smokejumper-0.9.0.tgz', []],
    ['the build on npm', 'https://registry.npmjs.org/smokejumper/-/smokejumper-0.9.0.tgz', ['the Action installed smokejumper from https://registry.npmjs.org/smokejumper/-/smokejumper-0.9.0.tgz, not the packed build']],
  ])('knows by its address that the Action installed %s', async (_name, resolved, problems) => {
    const env = await ended();
    const modules = join(env.RUNNER_TEMP as string, 'smokejumper/node_modules');
    await mkdir(modules, { recursive: true });
    await writeFile(join(modules, '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/smokejumper': { resolved } } }));
    expect(problemsOfAction({ ...env, WANT_OWN_CLI: 'true' })).toEqual(problems);
    expect(problemsOfAction(env).join('\n')).toMatch(/installed its own smokejumper/);
  });

  it('finds nothing wrong with a run that ended as expected and gave out its outputs', async () => {
    expect(problemsOfAction(await ended())).toEqual([]);
  });

  it.each([
    ['an Action that passed where it had to fail', { OUTCOME: 'success' }, /ended as success, not failure/],
    ['another exit code, such as a setup error', { EXIT_CODE: '2' }, /exit-code is "2", not "1"/],
    ['no exit code', { EXIT_CODE: '' }, /exit-code is "", not "1"/],
    ['another verdict, such as a fault that was not found', { VERDICT: '0' }, /verdict is "0", not "1"/],
    ['a crawl that did not run beside the specs', { WANT_CRAWL: 'true' }, /crawl-run-id is empty/],
    ['a crawl beside the specs without its report', { WANT_CRAWL: 'true', CRAWL_RUN_ID: 'x' }, /crawl-report: cannot read/],
    ['a comment that could not be written', { WANT_COMMENT: 'true', COMMENT: 'failure' }, /the comment ended as "failure"/],
    ['a comment that was not tried', { WANT_COMMENT: 'true' }, /the comment ended as "skipped"/],
    ['a case that does not say its verdict', { VERDICT: '', WANT_VERDICT: '' }, /WANT_VERDICT/],
    ['a crawl beside the specs that nobody asked for', { CRAWL_RUN_ID: '20261228-cd34' }, /crawl-run-id is "20261228-cd34"/],
    ['a CLI of the project where the Action had to bring its own', { WANT_OWN_CLI: 'true' }, /did not install its own smokejumper/],
    ['no run', { RUN_ID: '', ARTIFACT_NAME: '' }, /run-id is empty/],
    ['an artifact name that is not the run’s', { ARTIFACT_NAME: 'smokejumper-other' }, /artifact-name/],
    ['no report file', { REPORT: '' }, /report/],
    ['nothing expected at all', { WANT_OUTCOME: '', WANT_EXIT: '' }, /WANT_OUTCOME/],
  ])('fails %s', async (_name, over, message) => {
    expect(problemsOfAction(await ended(over)).join('\n')).toMatch(message);
  });

  // the cases with a login (0.10.0)
  const SIGNED_IN = { run: { ci: { ai: 'off' }, crawlAuth: 'user' } };
  const WITHHELD = { run: { ci: { ai: 'off', withheld: { why: 'fork', signIns: ['user'], specs: [], more: 0 } } } };
  const GAVE_NO_SECRETS = { WANT_WITHHELD: 'true', WANT_RUN: 'none', OUTCOME: 'success', EXIT_CODE: '0', VERDICT: '0' };
  const NO_RUN = { WANT_RUN: 'none', RUN_ID: '', ARTIFACT_NAME: '', REPORT: '' };

  it.each<[string, Record<string, string>, unknown]>([
    ['a signed-in run that was held back', { WANT_HELD: 'true', ARTIFACT_NAME: '' }, SIGNED_IN],
    ['a job that ended before a run, where that is expected', NO_RUN, undefined],
    // whatever the row says of an ordinary run: the sign-in is left out, and the job passes
    ['a run whose sign-in GitHub gave no secrets', GAVE_NO_SECRETS, WITHHELD],
  ])('finds nothing wrong with %s', async (_name, over, report) => {
    expect(problemsOfAction(await ended(over, report))).toEqual([]);
  });

  it.each<[string, Record<string, string>, unknown, string[]]>([
    ['a signed-in run that was uploaded', { WANT_HELD: 'true' }, SIGNED_IN, ['artifact-name is "smokejumper-ci-20261228-ab12": the signed-in run was uploaded']],
    ['a run that did not sign in where it had to', { WANT_HELD: 'true', ARTIFACT_NAME: '' }, { run: { ci: { ai: 'off' } } }, ['report: run.crawlAuth is undefined, not "user"']],
    ['a run that was held back where nothing asks for it', { ARTIFACT_NAME: '' }, SIGNED_IN, ['artifact-name "" is not that of run "ci/20261228-ab12"']],
    ['a run where none could be', { ...NO_RUN, RUN_ID: 'x', ARTIFACT_NAME: 'smokejumper-x', REPORT: '/r.json' }, undefined, ['run-id is "x", and this case ends before a run', 'artifact-name is "smokejumper-x", and this case ends before a run', 'report is "/r.json", and this case ends before a run']],
    ['a run without the note of a withheld sign-in', GAVE_NO_SECRETS, SIGNED_IN, ['report: it has no run.ci.withheld, so nothing says that the sign-in was left out']],
    ['a job that is red for a contributor who cannot correct it', { ...GAVE_NO_SECRETS, OUTCOME: 'failure', EXIT_CODE: '2', VERDICT: '2' }, WITHHELD, ['the Action ended as failure, not success', 'exit-code is "2", not "0"', 'verdict is "2", not "0"']],
    ['a withheld sign-in that nobody expects', {}, WITHHELD, ['report: it has run.ci.withheld, so the sign-in was left out']],
    ['a value of WANT_RUN that it does not know', { WANT_RUN: 'no' }, undefined, ['WANT_RUN is "no"; it is "none" or empty']],
  ])('fails %s', async (_name, over, report, problems) => {
    expect(problemsOfAction(await ended(over, report))).toEqual(problems);
  });

  it.each([
    ['a report that is not of a CI run', { run: {} }],
    ['a report that is not JSON', 'not json'],
  ])('fails %s', async (_name, report) => {
    expect(problemsOfAction(await ended({}, report)).join('\n')).toMatch(/report/);
  });
});
