/**
 * Fails the job `action` of ci.yml unless the Action ended as the case expects and gave out what a later job reads (D614).
 * The planted-fault case runs the Action with continue-on-error, so this is what fails it when it passes or breaks otherwise.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

type Env = Readonly<Record<string, string | undefined>>;

interface RunPart {
  ci?: { withheld?: unknown };
  crawlAuth?: string;
}

/** What is wrong with the file that the output `name` gives: it has to be the report of a CI run that `judge` finds right. */
function reportProblems(name: string, path: string, judge: (run: RunPart) => string[] = () => []): string[] {
  let report: { run?: RunPart } | null;
  try {
    report = JSON.parse(readFileSync(path, 'utf8')) as typeof report;
  } catch (e) {
    return [`${name}: cannot read ${JSON.stringify(path)}: ${(e as Error).message.split('\n')[0]}`];
  }
  if (report?.run?.ci === undefined) return [`${name}: it has no run.ci, so it is not of a CI run`];
  return judge(report.run).map((problem) => `${name}: ${problem}`);
}

/** What only some cases do: a crawl beside the specs, and the comment on the pull request. */
function problemsOfCase({ CRAWL_RUN_ID = '', CRAWL_REPORT = '', WANT_CRAWL, COMMENT = '', WANT_COMMENT }: Env): string[] {
  const problems: string[] = [];
  if (WANT_CRAWL === 'true') problems.push(...reportProblems('crawl-report', CRAWL_REPORT));
  // the step of the comment never fails the Action, so nothing else says that it did
  if (WANT_COMMENT === 'true' && COMMENT !== 'success') problems.push(`the comment ended as ${JSON.stringify(COMMENT)}, not "success"`);
  if (WANT_CRAWL === 'true' && CRAWL_RUN_ID === '') problems.push('crawl-run-id is empty: no crawl ran beside the specs');
  if (WANT_CRAWL !== 'true' && CRAWL_RUN_ID !== '') problems.push(`crawl-run-id is ${JSON.stringify(CRAWL_RUN_ID)}, and this case has one run`);
  return problems;
}

/** For a site that lists none the Action installs smokejumper itself, and from the registry of this job: npm has a build under the same version after a release. */
function problemsOfOwnCli({ RUNNER_TEMP = '', WANT_OWN_CLI }: Env): string[] {
  const list = join(RUNNER_TEMP, 'smokejumper/node_modules/.package-lock.json');
  if (!existsSync(list)) return WANT_OWN_CLI === 'true' ? ['the Action did not install its own smokejumper'] : [];
  if (WANT_OWN_CLI !== 'true') return ['the Action installed its own smokejumper beside that of the project'];
  const { packages } = JSON.parse(readFileSync(list, 'utf8')) as { packages?: Record<string, { resolved?: string }> };
  const from = packages?.['node_modules/smokejumper']?.resolved ?? 'nowhere';
  return from.startsWith('http://127.0.0.1:') ? [] : [`the Action installed smokejumper from ${from}, not the packed build`];
}

/** The run of the case, its artifact and its report. A signed-in run is held back, as this repository is public (D704). */
function problemsOfRun({ RUN_ID = '', ARTIFACT_NAME = '', REPORT = '', WANT_HELD, WANT_WITHHELD }: Env): string[] {
  const problems: string[] = [];
  const held = WANT_HELD === 'true';
  if (RUN_ID === '') problems.push('run-id is empty: no run was written');
  else if (held && ARTIFACT_NAME !== '') problems.push(`artifact-name is ${JSON.stringify(ARTIFACT_NAME)}: the signed-in run was uploaded`);
  else if (!held && ARTIFACT_NAME !== `smokejumper-${RUN_ID.replaceAll('/', '-')}`) problems.push(`artifact-name ${JSON.stringify(ARTIFACT_NAME)} is not that of run ${JSON.stringify(RUN_ID)}`);
  const judge = ({ ci, crawlAuth }: RunPart): string[] => [
    ...(held && crawlAuth !== 'user' ? [`run.crawlAuth is ${JSON.stringify(crawlAuth)}, not "user"`] : []),
    ...(WANT_WITHHELD === 'true' && ci?.withheld === undefined ? ['it has no run.ci.withheld, so nothing says that the sign-in was left out'] : []),
    ...(WANT_WITHHELD !== 'true' && ci?.withheld !== undefined ? ['it has run.ci.withheld, so the sign-in was left out'] : []),
  ];
  return [...problems, ...reportProblems('report', REPORT, judge)];
}

/** A case that has to end before a run has nothing to give out. */
const problemsOfNoRun = ({ RUN_ID = '', ARTIFACT_NAME = '', REPORT = '' }: Env): string[] =>
  Object.entries({ 'run-id': RUN_ID, 'artifact-name': ARTIFACT_NAME, report: REPORT })
    .filter(([, value]) => value !== '')
    .map(([name, value]) => `${name} is ${JSON.stringify(value)}, and this case ends before a run`);

/** What the case has to end as. Where GitHub gives the run no secrets, the sign-in is left out and the job passes, whatever the row says of an ordinary run (D703). */
const wantedOf = (env: Env): Env => (env.WANT_WITHHELD === 'true' ? { ...env, WANT_OUTCOME: 'success', WANT_EXIT: '0', WANT_VERDICT: '0', WANT_RUN: '' } : env);

export function problemsOfAction(given: Env): string[] {
  const env = wantedOf(given);
  const { OUTCOME = '', WANT_OUTCOME = '', EXIT_CODE = '', WANT_EXIT = '', VERDICT = '', WANT_VERDICT = '', WANT_RUN = '' } = env;
  const problems: string[] = [];
  if (WANT_OUTCOME === '' || WANT_EXIT === '' || WANT_VERDICT === '') return ['WANT_OUTCOME, WANT_EXIT and WANT_VERDICT must say how the case ends'];
  if (WANT_RUN !== '' && WANT_RUN !== 'none') return [`WANT_RUN is ${JSON.stringify(WANT_RUN)}; it is "none" or empty`];
  if (OUTCOME !== WANT_OUTCOME) problems.push(`the Action ended as ${OUTCOME}, not ${WANT_OUTCOME}`);
  if (EXIT_CODE !== WANT_EXIT) problems.push(`exit-code is ${JSON.stringify(EXIT_CODE)}, not ${JSON.stringify(WANT_EXIT)}`);
  if (VERDICT !== WANT_VERDICT) problems.push(`verdict is ${JSON.stringify(VERDICT)}, not ${JSON.stringify(WANT_VERDICT)}`);
  problems.push(...(WANT_RUN === 'none' ? problemsOfNoRun(env) : problemsOfRun(env)), ...problemsOfCase(env), ...problemsOfOwnCli(env));
  return problems;
}

function main(): void {
  const problems = problemsOfAction(process.env);
  for (const problem of problems) process.stdout.write(`::error::${problem.replaceAll('\n', ' ')}\n`);
  if (problems.length === 0) process.stdout.write(`the Action ended as ${process.env.OUTCOME} with exit code ${process.env.EXIT_CODE}, as expected\n`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
