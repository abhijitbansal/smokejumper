import { isCheckId, LOST_SIGN_IN, UNREAD_LINKS, wasRefused, type Report } from '@smokejumper/core';

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

/** The cause of a run that skipped work for its budget, and the one named when an exit code 3 report records no cause. */
export const BUDGET_CAUSE = 'the budget ran out before the run completed';

/** The cause named when an exit code 3 report has no page pass and records no cause: a `run --changed` had only new routes and opened no page of them (D424, D427). */
export const NO_PAGE_CAUSE = 'no page was checked (see the warnings)';

/** What a report records as the reasons of an exit code 3: work skipped for the budget, pages the site refused, page passes with a check that threw, flows that need a model. */
export interface IncompleteReasons {
  budget: boolean;
  /** page passes the site refused, on which no check ran */
  refused: number;
  /** page passes with a check that did not complete */
  pagesThrew: number;
  /** a crawl could not read the links of its start page */
  unreadLinks: boolean;
  /** every link of a signed-in crawl was sent to another origin */
  lostSignIn: boolean;
  /** flows that need a model or a cached action */
  needModel: number;
  /** flows stopped by a name that several elements have; not among `needModel` */
  ambiguous: number;
}

export function incompleteReasons(report: Report): IncompleteReasons {
  const budget =
    report.summary.budgetExhausted ||
    report.pages.some((p) => p.skipped !== undefined) ||
    report.flows.some((f) => f.status === 'skipped-budget') ||
    report.judgments.some((j) => j.verdict === 'skipped-budget');
  const pagesThrew = report.pages.filter((p) => p.incomplete?.some(isCheckId)).length;
  const unreadLinks = report.pages.some((p) => p.incomplete?.includes(UNREAD_LINKS));
  const lostSignIn = report.pages.some((p) => p.incomplete?.includes(LOST_SIGN_IN));
  const ambiguous = report.summary.flows.ambiguous ?? 0;
  const needModel = (report.summary.flows.needModel ?? 0) - ambiguous;
  return { budget, refused: report.pages.filter(wasRefused).length, pagesThrew, unreadLinks, lostSignIn, needModel, ambiguous };
}

/** One clause per recorded reason, in the order the budget, a refusal, a check that threw, a flow that needs a model; empty when the report records none. */
export function reasonCauses(why: IncompleteReasons): string[] {
  const causes: string[] = [];
  if (why.budget) causes.push(BUDGET_CAUSE);
  if (why.refused > 0) causes.push(`the site refused ${plural(why.refused, 'page check')}, which looks like protection against automated visits`);
  if (why.pagesThrew > 0) causes.push(`${plural(why.pagesThrew, 'page pass', 'page passes')} had a check that did not complete`);
  if (why.unreadLinks) causes.push('the links of the start page of a crawl could not be read');
  if (why.lostSignIn) causes.push('every link of a signed-in crawl was sent to another origin, so the sign-in may be lost');
  if (why.needModel > 0) causes.push(`${plural(why.needModel, 'flow')} ${why.needModel === 1 ? 'needs' : 'need'} a model or a cached action`);
  if (why.ambiguous > 0) causes.push(`${plural(why.ambiguous, 'flow')} ${why.ambiguous === 1 ? 'is' : 'are'} stopped by a name that several elements have`);
  return causes;
}

/**
 * Why an exit code 3 report is incomplete, one clause per cause: the budget ran out (or work was
 * skipped for it), the site refused pages, a check threw on some page passes, flows need a model or a cached action. Never
 * empty: a report that names none of them had no page to check, or is incomplete for the budget.
 */
export function incompleteCauses(report: Report): string[] {
  const causes = reasonCauses(incompleteReasons(report));
  if (causes.length > 0) return causes;
  return report.pages.length === 0 ? [NO_PAGE_CAUSE] : [BUDGET_CAUSE];
}

/** The causes as one phrase: `a`, `a and b`, `a, b and c`. */
export function joinCauses(causes: readonly string[]): string {
  return causes.length === 1 ? (causes[0] as string) : `${causes.slice(0, -1).join(', ')} and ${causes.at(-1)}`;
}
