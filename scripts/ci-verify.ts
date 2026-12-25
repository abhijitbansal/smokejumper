import { fileURLToPath } from 'node:url';

/** The `needs` context of a GitHub Actions job: how each job it waits for ended, and what that job gave out. */
export type Needs = Readonly<Record<string, { result: string; outputs: Readonly<Record<string, string>> }>>;

/** The job names of the plan, or null when the text is not a list of names that holds the unit tests, which always run. */
function plannedJobs(text: string): string[] | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return Array.isArray(value) && value.every((name) => typeof name === 'string') && value.includes('unit') ? value : null;
}

/**
 * Why the check `verify` must fail; empty when it passes. A skipped job is fine only when the plan left it out: GitHub also
 * skips a job whose own needs failed, and a required check that took that for a pass would let anything through.
 */
export function problemsOf(needs: Needs): string[] {
  const { plan, ...jobs } = needs;
  if (plan?.result !== 'success') return [`plan: ended as ${JSON.stringify(plan?.result ?? 'missing')}, so nothing says what had to run`];
  const text = plan.outputs.run ?? '';
  const planned = plannedJobs(text);
  if (planned === null) return [`plan: its list of jobs cannot be used: ${JSON.stringify(text)}`];
  const problems = planned.filter((name) => jobs[name] === undefined).map((name) => `${name}: planned, but verify does not wait for it`);
  for (const [name, { result }] of Object.entries(jobs)) {
    const isPlanned = planned.includes(name);
    if (result !== (isPlanned ? 'success' : 'skipped')) problems.push(`${name}: ${isPlanned ? 'planned' : 'not planned'}, but it ended as ${JSON.stringify(result)}`);
  }
  return problems;
}

function main(): void {
  const needs = JSON.parse(process.env.NEEDS ?? '{}') as Needs;
  const problems = problemsOf(needs);
  for (const [name, { result }] of Object.entries(needs)) process.stdout.write(`${name}: ${result}\n`);
  for (const problem of problems) process.stdout.write(`::error::${problem}\n`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
