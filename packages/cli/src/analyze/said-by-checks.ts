/**
 * What the code checks of a run said about its console, its requests and its loading, a line for each kind (D655). The
 * analysis pack holds it: an anomaly that says one of them again adds nothing to the report, and its writer could not know.
 */
import type { Finding } from '@smokejumper/core';

/** The checks that read what the analysis reads, in the order of the pack. */
const CHECKS = ['console', 'failed-requests', 'duplicate-requests', 'perf'] as const;

export interface CheckSaid {
  check: string;
  /** the rule of `perf`, whose rules are about different things */
  rule?: string;
  /** how many findings */
  count: number;
  /** the message of the first */
  message: string;
  /** every route that has one, by name */
  routes: string[];
}

function ruleOf(finding: Finding): { rule?: string } {
  const rule = finding.source === 'perf' ? finding.details?.ruleId : undefined;
  return typeof rule === 'string' ? { rule } : {};
}

/** One entry for each check, and for each rule of `perf`, in the order of `CHECKS` and then of the report. */
export function saidByChecks(findings: readonly Finding[]): CheckSaid[] {
  return CHECKS.flatMap((check) => {
    const kinds = new Map<string, CheckSaid>();
    for (const finding of findings) {
      if (finding.source !== check || finding.status !== 'new') continue;
      const { rule } = ruleOf(finding);
      const said = kinds.get(rule ?? '') ?? { check, ...ruleOf(finding), count: 0, message: finding.message, routes: [] };
      said.count += 1;
      if (!said.routes.includes(finding.route)) said.routes.push(finding.route);
      kinds.set(rule ?? '', said);
    }
    return [...kinds.values()].map((said) => ({ ...said, routes: said.routes.sort() }));
  });
}
