/**
 * The two lines under the verdict that explain it (D449): why a run of draft specs passes, and how many spec rules a model
 * judged as failed. Neither changes the verdict.
 */
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { failedRules, namedRules } from '../failed-rules';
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

/** The failed statements named under the verdict: few and short, so that the first fix below stays near. */
const NAMED_RULES = { most: 2, chars: 70 };

/**
 * The spec rules judged as failed, by the judge of the run or by an agent after it: each rule once, or the count of the
 * summary where that is larger. The first few are named (D473).
 */
export function judgmentsLine(report: Report): string {
  const failed = failedRules([...report.judgments, ...(report.review?.judgments ?? [])]);
  const rules = Math.max(failed.length, countOf(report.summary.judgments?.fail));
  if (rules === 0) return '';
  const named = failed.length === 0 ? '' : `: ${namedRules(failed, NAMED_RULES, (text) => text)}`;
  return `<p class="cause" data-field="judgments"><b>${e(COPY.ai.badge)}</b> ${e(`${COPY.verdict.ruleFails(rules)}${named}`)}</p>`;
}
