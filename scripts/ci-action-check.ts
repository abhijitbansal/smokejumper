/**
 * Fails the job `action` of ci.yml unless the Action ended as the case expects and gave out what a later job reads (D614).
 * The planted-fault case runs the Action with continue-on-error, so this is what fails it when it passes or breaks otherwise.
 */
import { readFileSync } from 'node:fs';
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

export function problemsOfAction(env: Env): string[] {
  const { OUTCOME = '', WANT_OUTCOME = '', EXIT_CODE = '', WANT_EXIT = '', RUN_ID = '', ARTIFACT_NAME = '', REPORT = '' } = env;
  const problems: string[] = [];
  if (WANT_OUTCOME === '' || WANT_EXIT === '') return ['WANT_OUTCOME and WANT_EXIT must say how the case ends'];
  if (OUTCOME !== WANT_OUTCOME) problems.push(`the Action ended as ${OUTCOME}, not ${WANT_OUTCOME}`);
  if (EXIT_CODE !== WANT_EXIT) problems.push(`exit-code is ${JSON.stringify(EXIT_CODE)}, not ${JSON.stringify(WANT_EXIT)}`);
  if (RUN_ID === '') problems.push('run-id is empty: no run was written');
  else if (ARTIFACT_NAME !== `smokejumper-${RUN_ID.replaceAll('/', '-')}`) problems.push(`artifact-name ${JSON.stringify(ARTIFACT_NAME)} is not that of run ${JSON.stringify(RUN_ID)}`);
  const broken = reportProblem(REPORT);
  if (broken !== null) problems.push(broken);
  return problems;
}

function main(): void {
  const problems = problemsOfAction(process.env);
  for (const problem of problems) process.stdout.write(`::error::${problem.replaceAll('\n', ' ')}\n`);
  if (problems.length === 0) process.stdout.write(`the Action ended as ${process.env.OUTCOME} with exit code ${process.env.EXIT_CODE}, as expected\n`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
