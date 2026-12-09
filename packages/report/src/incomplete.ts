import type { Report } from '@smokejumper/core';

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

/**
 * Why an exit code 3 report is incomplete, one clause per cause: the budget ran out (or work was
 * skipped for it), a check threw on some page passes, flows need a model or a cached action. Never
 * empty: a report that names none of them is still incomplete for the budget.
 */
export function incompleteCauses(report: Report): string[] {
  const skipped =
    report.summary.budgetExhausted ||
    report.pages.some((p) => p.skipped !== undefined) ||
    report.flows.some((f) => f.status === 'skipped-budget') ||
    report.judgments.some((j) => j.verdict === 'skipped-budget');
  const incompletePages = report.pages.filter((p) => (p.incomplete?.length ?? 0) > 0).length;
  const needModel = report.summary.flows.needModel ?? 0;
  const causes: string[] = [];
  if (skipped) causes.push('the budget ran out before the run completed');
  if (incompletePages > 0) causes.push(`${plural(incompletePages, 'page pass', 'page passes')} had a check that did not complete`);
  if (needModel > 0) causes.push(`${plural(needModel, 'flow')} ${needModel === 1 ? 'needs' : 'need'} a model or a cached action`);
  return causes.length === 0 ? ['the budget ran out before the run completed'] : causes;
}

/** The causes as one phrase: `a`, `a and b`, `a, b and c`. */
export function joinCauses(causes: readonly string[]): string {
  return causes.length === 1 ? (causes[0] as string) : `${causes.slice(0, -1).join(', ')} and ${causes.at(-1)}`;
}
