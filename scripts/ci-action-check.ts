/**
 * Fails the job `action` of ci.yml unless the Action ended as the case expects and gave out what a later job reads (D614).
 * The planted-fault case runs the Action with continue-on-error, so this is what fails it when it passes or breaks otherwise.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

type Env = Readonly<Record<string, string | undefined>>;

/** Why the report named by REPORT is not the report of a `run --ci`, or null. */
function reportProblem(path: string): string | null {
  let report: unknown;
  try {
    report = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return `report: cannot read ${JSON.stringify(path)}: ${(e as Error).message.split('\n')[0]}`;
  }
  const ci = (report as { run?: { ci?: unknown } } | null)?.run?.ci;
  return ci === undefined ? 'report: it has no run.ci, so the Action did not run `run --ci`' : null;
}

/** What only some cases do: a crawl beside the specs, and a CLI that the Action installs for a site that lists none. */
function problemsOfCase({ CRAWL_RUN_ID = '', WANT_CRAWL, RUNNER_TEMP = '', WANT_OWN_CLI }: Env): string[] {
  const problems: string[] = [];
  if (WANT_CRAWL === 'true' && CRAWL_RUN_ID === '') problems.push('crawl-run-id is empty: no crawl ran beside the specs');
  if (WANT_CRAWL !== 'true' && CRAWL_RUN_ID !== '') problems.push(`crawl-run-id is ${JSON.stringify(CRAWL_RUN_ID)}, and this case has one run`);
  const own = existsSync(join(RUNNER_TEMP, 'smokejumper/node_modules/.bin/smokejumper'));
  if (own !== (WANT_OWN_CLI === 'true')) problems.push(own ? 'the Action installed its own smokejumper beside that of the project' : 'the Action did not install its own smokejumper');
  return problems;
}

export function problemsOfAction(env: Env): string[] {
  const { OUTCOME = '', WANT_OUTCOME = '', EXIT_CODE = '', WANT_EXIT = '', RUN_ID = '', ARTIFACT_NAME = '', REPORT = '', VERDICT = '', WANT_VERDICT = '' } = env;
  const problems: string[] = [];
  if (WANT_OUTCOME === '' || WANT_EXIT === '') return ['WANT_OUTCOME and WANT_EXIT must say how the case ends'];
  if (OUTCOME !== WANT_OUTCOME) problems.push(`the Action ended as ${OUTCOME}, not ${WANT_OUTCOME}`);
  if (EXIT_CODE !== WANT_EXIT) problems.push(`exit-code is ${JSON.stringify(EXIT_CODE)}, not ${JSON.stringify(WANT_EXIT)}`);
  if (VERDICT !== WANT_VERDICT) problems.push(`verdict is ${JSON.stringify(VERDICT)}, not ${JSON.stringify(WANT_VERDICT)}`);
  if (RUN_ID === '') problems.push('run-id is empty: no run was written');
  else if (ARTIFACT_NAME !== `smokejumper-${RUN_ID.replaceAll('/', '-')}`) problems.push(`artifact-name ${JSON.stringify(ARTIFACT_NAME)} is not that of run ${JSON.stringify(RUN_ID)}`);
  const broken = reportProblem(REPORT);
  if (broken !== null) problems.push(broken);
  problems.push(...problemsOfCase(env));
  return problems;
}

function main(): void {
  const problems = problemsOfAction(process.env);
  for (const problem of problems) process.stdout.write(`::error::${problem.replaceAll('\n', ' ')}\n`);
  if (problems.length === 0) process.stdout.write(`the Action ended as ${process.env.OUTCOME} with exit code ${process.env.EXIT_CODE}, as expected\n`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
