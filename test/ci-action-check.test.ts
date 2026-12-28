// The step that follows the Action in CI (D614): it passes only when the Action ended as that case expects and gave out what
// a later job would read. The fault case runs with continue-on-error, so this check is all that fails it.
import { writeFile } from 'node:fs/promises';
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
    ...over,
  };
}

describe('the check of an Action run', () => {
  it('finds nothing wrong with a run that ended as expected and gave out its outputs', async () => {
    expect(problemsOfAction(await ended())).toEqual([]);
  });

  it.each([
    ['an Action that passed where it had to fail', { OUTCOME: 'success' }, /ended as success, not failure/],
    ['another exit code, such as a setup error', { EXIT_CODE: '2' }, /exit-code is "2", not "1"/],
    ['no exit code', { EXIT_CODE: '' }, /exit-code is "", not "1"/],
    ['no run', { RUN_ID: '', ARTIFACT_NAME: '' }, /run-id is empty/],
    ['an artifact name that is not the run’s', { ARTIFACT_NAME: 'smokejumper-other' }, /artifact-name/],
    ['no report file', { REPORT: '' }, /report/],
    ['nothing expected at all', { WANT_OUTCOME: '', WANT_EXIT: '' }, /WANT_OUTCOME/],
  ])('fails %s', async (_name, over, message) => {
    expect(problemsOfAction(await ended(over)).join('\n')).toMatch(message);
  });

  it.each([
    ['a report that is not of a CI run', { run: {} }],
    ['a report that is not JSON', 'not json'],
  ])('fails %s', async (_name, report) => {
    expect(problemsOfAction(await ended({}, report)).join('\n')).toMatch(/report/);
  });
});
