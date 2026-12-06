import type { Report } from '@smokejumper/core';

/** The prefix `buildReport` gives the warning it adds for a crashed run (summary.exitCode 2). */
const CRASH_PREFIX = 'run stopped early: ';

/** The message of the crash that stopped the run, or null when the run did not crash or no warning names it. */
export function crashMessage(report: Report): string | null {
  if (report.summary.exitCode !== 2) return null;
  const warning = report.warnings.findLast((w) => w.startsWith(CRASH_PREFIX));
  return warning === undefined ? null : warning.slice(CRASH_PREFIX.length);
}
