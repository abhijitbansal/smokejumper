/**
 * The two lines under the verdict that explain it (D449): why a run of draft specs passes, and how many spec rules a model
 * judged as failed. Neither changes the verdict.
 */
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { COPY } from './copy';

const countOf = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0);
const line = (name: string, text: string): string => `<p class="cause" data-field="${name}">${e(text)}</p>`;

/** Whether the draft specs counted are all the specs that ran; false where the report does not list them. */
function areAllOfTheRun(report: Report, drafts: number): boolean {
  const ran = (report.run.asked?.specs ?? []).filter((s) => s.run === 'yes');
  return ran.length === drafts && ran.every((s) => s.status === 'draft');
}

/** On a run that passed: what would fail it if its draft specs were approved. Empty when the report counts none. */
export function draftsLine(report: Report): string {
  const failures = report.summary.draftFailures;
  const specs = countOf(failures?.specs);
  const [findings, journeys] = [countOf(failures?.findings), countOf(failures?.journeys)];
  if (specs === 0 || findings + journeys === 0) return '';
  return line('drafts', COPY.verdict.passForDrafts(specs, areAllOfTheRun(report, specs), findings, journeys));
}

/**
 * The spec rules judged as failed, by the judge of the run or by an agent after it: each rule once, or the count of the
 * summary where that is larger.
 */
export function judgmentsLine(report: Report): string {
  const failed = [...report.judgments, ...(report.review?.judgments ?? [])].filter((j) => j.verdict === 'fail');
  const rules = Math.max(new Set(failed.map((j) => `${j.route}\u0000${j.invariant}`)).size, countOf(report.summary.judgments?.fail));
  return rules === 0 ? '' : `<p class="cause" data-field="judgments"><b>${e(COPY.ai.badge)}</b> ${e(COPY.verdict.ruleFails(rules))}</p>`;
}
