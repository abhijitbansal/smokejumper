// The step `hold` of the Action: a run that opened pages with a sign-in shows the account on its screenshots, and any GitHub user
// can download an artifact of a public repository. So it decides, for each run by itself, what the step `upload` gets to see.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from './helpers/tmp';
import { evaluateEnv, loadAction, parseOutputs, runScript, step } from './action-shared';

const PUBLIC = { repository: { private: false } };
const PRIVATE = { repository: { private: true } };

const ONE = { 'run-id': 'pr-7/r1', 'run-path': 'runs/pr-7/r1', 'artifact-name': 'smokejumper-pr-7-r1' };
const TWO = { ...ONE, 'crawl-run-id': 'pr-7/c1', 'crawl-run-path': 'runs/pr-7/c1' };
/** `ci.test: both` where the specs ended before they wrote a report. */
const CRAWL_BESIDE_NOTHING = { 'crawl-run-id': 'pr-7/c1', 'crawl-run-path': 'runs/pr-7/c1', 'artifact-name': 'smokejumper-pr-7-c1' };

const NOTHING = { 'run-path': '', 'crawl-run-path': '', 'artifact-name': '' };
const THE_RUN = { 'run-path': 'runs/pr-7/r1', 'crawl-run-path': '', 'artifact-name': 'smokejumper-pr-7-r1' };
const BOTH = { 'run-path': 'runs/pr-7/r1', 'crawl-run-path': 'runs/pr-7/c1', 'artifact-name': 'smokejumper-pr-7-r1' };
/** Named after the run that is in it, as when the specs wrote no report. */
const THE_CRAWL = { 'run-path': '', 'crawl-run-path': 'runs/pr-7/c1', 'artifact-name': 'smokejumper-pr-7-c1' };

interface Case {
  run: Record<string, string>;
  /** the event file; text is written as it is, and undefined means that there is no file */
  event?: unknown;
  switchedOn?: boolean;
  /** what each report.json holds, for a smokejumper that does not write `signed-in` */
  reports?: { run?: unknown; crawl?: unknown };
}

async function hold({ run, event, switchedOn = false, reports = {} }: Case): Promise<{ uploaded: Record<string, string>; stdout: string }> {
  const dir = await makeTempDir('sj-hold-');
  const file = (name: string, content: unknown): string => {
    const path = join(dir, name);
    if (content !== undefined) writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
    return path;
  };
  const output = file('github-output', '');
  const { action } = loadAction();
  const s = step(action, 'hold');
  const outputs = { ...run, ...(run['run-path'] ? { report: file('run.json', reports.run) } : {}), ...(run['crawl-run-path'] ? { 'crawl-report': file('crawl.json', reports.crawl) } : {}) };
  const env = evaluateEnv(s.env, { inputs: { 'upload-signed-in': String(switchedOn) }, steps: { run: outputs } });
  const ran = await runScript(s.run ?? '', {
    cwd: dir,
    scriptDir: dir,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', GITHUB_OUTPUT: output, GITHUB_EVENT_PATH: file('event.json', event), ...env },
  });
  expect([ran.code, ran.stderr]).toEqual([0, '']);
  return { uploaded: parseOutputs(output), stdout: ran.stdout };
}

describe('what the Action uploads', () => {
  it.each<[string, Case, Record<string, string>]>([
    ['nothing of a signed-in crawl of a public repository', { run: { ...ONE, 'signed-in': 'crawl' }, event: PUBLIC }, NOTHING],
    ['nothing of signed-in specs of a public repository', { run: { ...ONE, 'signed-in': 'specs' }, event: PUBLIC }, NOTHING],
    ['the crawl only when the specs signed in', { run: { ...TWO, 'signed-in': 'specs' }, event: PUBLIC }, THE_CRAWL],
    ['the specs only when the crawl signed in', { run: { ...TWO, 'signed-in': 'crawl' }, event: PUBLIC }, THE_RUN],
    ['nothing when both signed in', { run: { ...TWO, 'signed-in': 'both' }, event: PUBLIC }, NOTHING],
    ['nothing of a signed-in crawl whose specs wrote no report', { run: { ...CRAWL_BESIDE_NOTHING, 'signed-in': 'crawl' }, event: PUBLIC }, NOTHING],
    ['both when both signed in and upload-signed-in is true', { run: { ...TWO, 'signed-in': 'both' }, event: PUBLIC, switchedOn: true }, BOTH],
    ['both signed-in runs of a private repository', { run: { ...TWO, 'signed-in': 'both' }, event: PRIVATE }, BOTH],
    ['both runs when none signed in', { run: { ...TWO, 'signed-in': 'none' }, event: PUBLIC }, BOTH],
    ['nothing signed in when there is no event file', { run: { ...ONE, 'signed-in': 'crawl' } }, NOTHING],
    ['nothing signed in when the event does not say whether the repository is private', { run: { ...ONE, 'signed-in': 'crawl' }, event: { repository: {} } }, NOTHING],
    ['nothing signed in when the event says private as a text', { run: { ...ONE, 'signed-in': 'crawl' }, event: { repository: { private: 'true' } } }, NOTHING],
    ['nothing signed in when the event file is broken', { run: { ...ONE, 'signed-in': 'crawl' }, event: '{' }, NOTHING],
    ['nothing when `signed-in` is a word of a later smokejumper', { run: { ...TWO, 'signed-in': 'some' }, event: PUBLIC }, NOTHING],
  ])('is %s', async (_what, given, uploaded) => {
    expect((await hold(given)).uploaded).toEqual(uploaded);
  });

  // smokejumper 0.9 writes no `signed-in`; its report says whether the run was signed in or sent headers
  it.each<[string, Case, Record<string, string>]>([
    ['everything when the reports say that no run was signed in', { run: TWO, event: PUBLIC, reports: { run: { run: { signedIn: false } }, crawl: { run: { signedIn: false } } } }, BOTH],
    ['only the run whose report says so', { run: TWO, event: PUBLIC, reports: { run: { run: { signedIn: true } }, crawl: { run: { signedIn: false } } } }, THE_CRAWL],
    ['nothing when the report does not say', { run: ONE, event: PUBLIC, reports: { run: { run: {} } } }, NOTHING],
    ['nothing when the report cannot be read', { run: ONE, event: PUBLIC, reports: { run: 'not json' } }, NOTHING],
    ['nothing when the report is gone', { run: ONE, event: PUBLIC }, NOTHING],
    ['everything with upload-signed-in', { run: ONE, event: PUBLIC, switchedOn: true, reports: { run: { run: { signedIn: true } } } }, THE_RUN],
    ['nothing of a signed-in crawl whose specs wrote no report', { run: CRAWL_BESIDE_NOTHING, event: PUBLIC, reports: { crawl: { run: { signedIn: true } } } }, NOTHING],
    ['everything in a private repository', { run: ONE, event: PRIVATE, reports: { run: { run: { signedIn: true } } } }, THE_RUN],
  ])('is, for a smokejumper that writes no `signed-in`, %s', async (_what, given, uploaded) => {
    expect((await hold(given)).uploaded).toEqual(uploaded);
  });
});

describe('the step that holds a run back', () => {
  // without it the upload has no name and no path, so a step that did not run uploads nothing
  it('runs whenever a run was written, and is the only source of what is uploaded', () => {
    const { action } = loadAction();
    expect(step(action, 'hold').if).toBe("always() && steps.run.outputs.artifact-name != ''");
    const upload = step(action, 'upload');
    expect(JSON.stringify([upload.if, upload.with])).not.toContain('steps.run.');
  });
});

describe('what the Action says of a run that it holds back', () => {
  it.each<[string, Record<string, string>, string]>([
    ['the one run', { ...ONE, 'signed-in': 'crawl' }, 'the run was not uploaded'],
    ['the specs of two', { ...TWO, 'signed-in': 'specs' }, 'the run of the specs was not uploaded'],
    ['the crawl of two', { ...TWO, 'signed-in': 'crawl' }, 'the crawl was not uploaded'],
    ['both', { ...TWO, 'signed-in': 'both' }, 'the run of the specs and the crawl were not uploaded'],
  ])('names %s and the switch, in one line', async (_what, run, words) => {
    const { stdout } = await hold({ run, event: PUBLIC });
    expect(stdout).toBe(
      `::notice::smokejumper: ${words}: a sign-in was used, so the screenshots can show the account, and this repository is not known to be private. To upload it all the same, set upload-signed-in: 'true'\n`,
    );
  });

  it('asks for an update when this smokejumper does not say whether it signed in, and takes no word from the report', async () => {
    const { stdout } = await hold({ run: ONE, event: PUBLIC, reports: { run: { run: { signedIn: true, url: 'http://app.test/::error::x' } } } });
    expect(stdout).toBe(
      "::notice::smokejumper: the run was not uploaded: this smokejumper does not say whether a sign-in was used, and this repository is not known to be private. Update it (npm i -D smokejumper@latest), or set upload-signed-in: 'true'\n",
    );
  });

  it('says nothing when everything is uploaded', async () => {
    expect((await hold({ run: { ...TWO, 'signed-in': 'none' }, event: PUBLIC })).stdout).toBe('');
    expect((await hold({ run: { ...TWO, 'signed-in': 'both' }, event: PRIVATE })).stdout).toBe('');
  });
});
