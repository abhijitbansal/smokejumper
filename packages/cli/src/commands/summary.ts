import { countPhrase, countRun, darkWords, ciNote, reportOnlyNote, type Report } from '@smokejumper/core';
import { anomalyCount, redirectsOf, redirectWords } from '@smokejumper/report';
import { incompleteLines } from '../incomplete';
import { nextLines } from '../next-steps/print';
import type { Hint } from '../next-steps/types';
import { screensLine, wasSignedIn } from '../screens-note';
import { plainLine } from '../text';
import type { GlobalOptions } from './shared';

/** `  dirty: 3 files are not committed (commit a1b2c3d on main)`, or null when the tree was clean or not checked. */
function dirtyLineOf(git: Report['run']['git']): string | null {
  if (!git || git.dirty !== true || git.changedFiles === null) return null;
  const files = `${git.changedFiles} ${git.changedFiles === 1 ? 'file is' : 'files are'} not committed`;
  const commit = git.commit.slice(0, 7);
  const where = git.branch === null ? `commit ${commit}, detached` : `commit ${commit} on ${plainLine(git.branch)}`;
  return `  dirty: ${files} (${where})`;
}

/** `anomalies: 3 flagged, ...` when the anomaly scan flagged something (D406). It counts the rows of the Anomalies table. */
export function anomalyLine(report: Report): string | undefined {
  const stats = report.analysisStats;
  if (stats === undefined || stats.flags === 0) return undefined;
  const { count, atLeast } = anomalyCount(stats);
  return `anomalies: ${atLeast ? 'at least ' : ''}${count} flagged, see the Anomalies tab of the report`;
}

/** The most skipped steps that the closing lines name; the report holds them all. */
const SHOWN_REDIRECTS = 5;

/** Each redirect with its destination (D571), the first of them: none passes unsaid. */
export function redirectLines(report: Report): string[] {
  const all = redirectsOf(report).map((r) => `${plainLine(r.route)} ${plainLine(redirectWords(r))}`);
  if (all.length <= SHOWN_REDIRECTS) return all;
  return [...all.slice(0, SHOWN_REDIRECTS), `... and ${all.length - SHOWN_REDIRECTS} more redirects`];
}

const SHOWN_SKIPPED_STEPS = 3;

/** `skipped step: <route> <flow>, step 1 "Click x": <why>`, once per step however many screen sizes ran it (D437). */
export function skippedStepLines(report: Report): string[] {
  const lines = new Set<string>();
  for (const flow of report.flows) {
    for (const step of flow.steps) {
      if (step.reason !== undefined) lines.add(plainLine(`skipped step: ${flow.route} ${flow.flowId}, step ${step.index + 1} "${step.text}": ${step.reason}`));
    }
  }
  const all = [...lines];
  if (all.length <= SHOWN_SKIPPED_STEPS) return all;
  const more = all.length - SHOWN_SKIPPED_STEPS;
  return [...all.slice(0, SHOWN_SKIPPED_STEPS), `... and ${more} more skipped ${more === 1 ? 'step' : 'steps'}`];
}

/** What `summary` adds to the flags of the command: the lines a run may print between its findings and its report path. */
export interface SummaryOptions extends GlobalOptions {
  /** the copy of the report for sharing (D339) */
  shareablePath?: string;
  /** how this run compares with an earlier one: one line, `compare: <text>` */
  compare?: string;
  /** next steps for a person, one `next: <reason>: <command>` line each (`next-steps/`) */
  next?: readonly Hint[];
}

/**
 * The text a run prints to stderr, in this order: the verdict, the findings, the warnings, `dirty:`, `compare:`, `anomalies:`,
 * `next:`, `shareable copy:` and `report:`, which stays last: the skill reads it. With `--quiet` only the verdict, its reasons and
 * `report:`.
 */
export function summary(report: Report, reportPath: string, opts: SummaryOptions): string {
  const s = report.summary;
  const verdict = s.exitCode === 0 ? 'PASS' : s.exitCode === 1 ? 'FAIL' : 'INCOMPLETE';
  const only = reportOnlyNote(report);
  const lines = [
    ...(only === null ? [] : [only]),
    `smokejumper ${verdict} (exit ${s.exitCode}): ${countPhrase(countRun(report))}; ${s.findings} finding${s.findings === 1 ? '' : 's'} (${s.gating} fail the run, ${s.suppressed} suppressed, ${s.baseline} baseline)`,
  ];
  lines.push(...incompleteLines(report));
  // part of the verdict, so `--quiet` keeps it: a green CI run that left something out is not a full one
  const ci = ciNote(report);
  if (ci !== null) lines.push(plainLine(ci));
  if (!opts.quiet) {
    const gating = report.findings.filter((f) => f.gating);
    for (const f of gating.slice(0, 10)) {
      lines.push(`  [${f.severity}] ${f.source} ${plainLine(f.route)}@${f.viewports.join(',')}${darkWords(f)}: ${plainLine(f.message)}`);
    }
    if (gating.length > 10) lines.push(`  ... and ${gating.length - 10} more gating findings`);
    lines.push(...skippedStepLines(report).map((line) => `  ${line}`));
    lines.push(...redirectLines(report).map((line) => `  ${line}`));
    if (report.warnings.length > 0) {
      lines.push(`  ${report.warnings.length} warning(s)${opts.verbose ? ':' : ' (see the report, or use --verbose)'}`);
      if (opts.verbose) for (const w of report.warnings) lines.push(`    ${plainLine(w)}`);
    }
  }
  const dirtyLine = opts.quiet ? null : dirtyLineOf(report.run.git);
  if (dirtyLine !== null) lines.push(dirtyLine);
  if (!opts.quiet) {
    if (opts.compare !== undefined) lines.push(`compare: ${plainLine(opts.compare)}`);
    const anomalies = anomalyLine(report);
    if (anomalies !== undefined) lines.push(anomalies);
    lines.push(...nextLines(opts.next ?? []));
    // the line before the path says what the copy shows; the path stays the end of its line, as the line that people copy
    if (opts.shareablePath !== undefined) lines.push(screensLine('copy', wasSignedIn(report)), `shareable copy: ${plainLine(opts.shareablePath)}`);
  }
  lines.push(`report: ${reportPath}`);
  return lines.join('\n') + '\n';
}
