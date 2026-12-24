/**
 * The two lines under the verdict that explain it (D449): why a run of draft specs passes, and how many spec rules a model
 * judged as failed. Neither changes the verdict.
 */
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { failedRules, namedRules } from '../failed-rules';
import { COPY } from './copy';
import { visible } from './shown';

const countOf = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0);
const line = (name: string, text: string): string => `<p class="cause" data-field="${name}">${e(text)}</p>`;

/** Whether the draft specs counted are all the specs that ran; false where the report does not list them. */
function areAllOfTheRun(report: Report, drafts: number): boolean {
  const ran = (report.run.asked?.specs ?? []).filter((s) => s.run === 'yes');
  return ran.length === drafts && ran.every((s) => s.status === 'draft');
}

/**
 * The sentence that says journeys of draft specs failed, or null when the report counts none. A passed run opens with it; an
 * incomplete one adds it under the sentence that says why (`journeysLine`).
 */
export function draftJourneys(report: Report): string | null {
  const failed = countOf(report.summary.draftFailures?.journeys);
  return failed === 0 ? null : COPY.verdict.draftJourneys(failed);
}

/** The same sentence as a line of its own, for an incomplete run; empty when the report counts none. */
export function journeysLine(report: Report): string {
  const failed = draftJourneys(report);
  return failed === null ? '' : line('draft-journeys', failed);
}

/**
 * On a run that passed: the findings that would fail it if its draft specs were approved. Empty when the report counts none.
 * Failed journeys are not repeated here: the verdict sentence says them (`draftJourneys`).
 */
export function draftsLine(report: Report): string {
  const failures = report.summary.draftFailures;
  const [specs, findings] = [countOf(failures?.specs), countOf(failures?.findings)];
  if (specs === 0 || findings === 0) return '';
  return line('drafts', COPY.verdict.passForDrafts(specs, areAllOfTheRun(report, specs), findings));
}

/** The failed statements named on the Overview: few and short. */
const NAMED_RULES = { most: 2, chars: 70 };

type Failed = ReturnType<typeof failedRules>;
const failedOf = (report: Report): Failed => failedRules([...report.judgments, ...(report.review?.judgments ?? [])]);
const namesOf = (failed: Failed): string => `: ${namedRules(failed.slice(0, NAMED_RULES.most), NAMED_RULES, (text) => text)}`;

/** The statements past those named, whole and closed: they are there to open, never a number alone (D473). */
function otherRules(failed: Failed): string {
  const rest = failed.slice(NAMED_RULES.most);
  if (rest.length === 0) return '';
  const items = rest.map((r) => `<li>${e(`“${visible(r.statement)}” (${visible(r.route)})`)}</li>`).join('');
  return `<details class="cause" data-part="more-rules"><summary>${e(COPY.verdict.moreRules(rest.length))}</summary><ul>${items}</ul></details>`;
}

/** The failures that the summary counts and the run's own list does not hold, as in a report that was cut. */
function unlisted(report: Report): number {
  const held = report.judgments.filter((j) => j.verdict === 'fail').length;
  return Math.max(0, countOf(report.summary.judgments?.fail) - held);
}

/**
 * The spec rules judged as failed, by the judge of the run or by an agent after it: each rule once, and those the report
 * counts without listing them, which the line says, so that its numbers add up. The first few are named and the others stand
 * in a fold (D473). On a phone the style sheet hides the names here and shows those of `judgedNames` instead: they would
 * push the first fix off the first screen.
 */
export function judgmentsLine(report: Report): string {
  const failed = failedOf(report);
  const missing = unlisted(report);
  const rules = failed.length + missing;
  if (rules === 0) return '';
  const names = failed.length === 0 ? '' : `<span data-part="rule-names">${e(namesOf(failed))}</span>`;
  const gap = missing === 0 ? '' : e(`; ${COPY.verdict.rulesNotListed(failed.length === 0 ? null : missing)}`);
  const line = `<p class="cause" data-field="judgments"><b>${e(COPY.ai.badge)}</b> ${e(COPY.verdict.ruleFails(rules))}${names}${gap}</p>`;
  const others = otherRules(failed);
  // the fold follows the last name on its line: a line of its own would push the first fix down
  return others === '' ? line : `<div class="cause rules">${line} ${others}</div>`;
}

/** The same names, to stand below the list of fixes: hidden except on a phone, so they are never shown or read aloud twice. */
export function judgedNames(report: Report): string {
  const failed = failedOf(report);
  if (failed.length === 0) return '';
  return `<p class="cause" data-part="judged-names"><b>${e(COPY.ai.badge)}</b> ${e(`${COPY.verdict.failedNamed}${namesOf(failed)}`)}</p>${otherRules(failed)}`;
}
