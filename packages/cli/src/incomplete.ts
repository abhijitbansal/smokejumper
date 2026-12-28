import { isCheckId, LOST_SIGN_IN, REFUSAL_PREFIX, REFUSED, UNREAD_LINKS, shownStatus, type Report } from '@smokejumper/core';
import { plainLine } from './text';

const passes = (n: number): string => (n === 1 ? '1 page pass' : `${n} page passes`);

/**
 * Why the pages of a run are not the whole picture, empty when they are. `summary.exitCode` cannot say: a
 * baseline run gates on everything it finds, and exit 1 hides an exit-3 cause. A flow that needs a model is
 * not counted: a baseline run never calls one (D160).
 */
export function incompleteReasons(report: Report): string[] {
  const skipped = report.pages.filter((p) => p.skipped !== undefined).length;
  const unfinished = report.pages.filter((p) => p.incomplete?.some(isCheckId)).length;
  const reasons: string[] = [];
  if (skipped > 0) reasons.push(`${passes(skipped)} skipped for the time budget`);
  if (unfinished > 0) reasons.push(`a check did not finish on ${passes(unfinished)}`);
  // the run counted what was refused and left out, so its own warning is the reason (D451)
  if (report.pages.some((p) => p.incomplete?.includes(REFUSED))) reasons.push(report.warnings.find((w) => w.startsWith(REFUSAL_PREFIX)) ?? `${REFUSAL_PREFIX}page checks; those pages were not checked`);
  if (report.pages.some((p) => p.incomplete?.includes(UNREAD_LINKS))) reasons.push('the links of the start page of a crawl could not be read');
  if (report.pages.some((p) => p.incomplete?.includes(LOST_SIGN_IN))) reasons.push('every link of a signed-in crawl was sent to another origin, so the sign-in may be lost');
  // a skipped pass sets this flag too: name it only when no pass shows why
  if (report.summary.budgetExhausted && skipped === 0) reasons.push('the budget ran out');
  // a page that did not load or landed elsewhere was never tested: recording it would hide the page from every later run (D172)
  const unreached = [...new Set(report.findings.filter((f) => f.source === 'page' && f.gating).map((f) => f.route))].sort();
  if (unreached.length > 0) reasons.push(`a page did not load or was sent elsewhere: ${unreached.join(', ')}`);
  return reasons;
}

/** The first step of such a flow that no rule could take, and why: "needs a model" alone does not say that rewording the step may do. */
function skipReason(report: Report, shown: 'skipped-no-model' | 'skipped-ambiguous'): string {
  for (const flow of report.flows) {
    if (shownStatus(flow) !== shown) continue;
    const step = flow.steps.find((s) => s.reason !== undefined);
    if (step !== undefined) return ` (${plainLine(flow.specId)}/${plainLine(flow.flowId)} step ${step.index + 1} "${plainLine(step.text)}": ${plainLine(step.reason as string)})`;
  }
  return '';
}

/**
 * The lines that say a run is incomplete or flaky, in the order the plain summary prints them: the flows that need a model, the
 * reasons the run is incomplete, and the flows that passed only on a retry. The plain summary and the summary box both print
 * exactly these, so the two never say it in different words. Printed with `--quiet` too: they are the verdict's cause.
 */
export function incompleteLines(report: Report): string[] {
  const { exitCode, flows } = report.summary;
  const needModel = flows.needModel ?? 0;
  const flaky = flows.flaky ?? 0;
  const lines: string[] = [];
  const ambiguous = flows.ambiguous ?? 0;
  const model = needModel - ambiguous;
  if (exitCode === 3 && model > 0) {
    lines.push(`INCOMPLETE: ${model} ${model === 1 ? 'flow needs' : 'flows need'} a model or a cached action${skipReason(report, 'skipped-no-model')}`);
  }
  if (exitCode === 3 && ambiguous > 0) {
    lines.push(`INCOMPLETE: ${ambiguous} ${ambiguous === 1 ? 'flow is' : 'flows are'} stopped by a name that several elements have${skipReason(report, 'skipped-ambiguous')}`);
  }
  // exit 3 means nothing gates (exit 1 wins), so the reasons are exactly why the run is incomplete
  if (exitCode === 3) {
    const reasons = incompleteReasons(report);
    if (reasons.length > 0) lines.push(`INCOMPLETE: ${reasons.join('; ')}`);
  }
  if (flaky > 0) lines.push(`${flaky} ${flaky === 1 ? 'flow' : 'flows'} passed only on a retry (flaky)`);
  return lines;
}
