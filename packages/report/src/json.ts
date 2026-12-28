import { gateCounts, ReportSchema, type Report } from '@smokejumper/core';
import { groupFindings } from './groups';
import { siteProblems } from './site-wide';

export function renderJson(report: Report): string {
  // `siteWide` and the routes of the gate are made at every write, so they never lag behind a review or a suppression
  const entries = siteProblems(report, groupFindings(report.findings)).map((problem) => problem.entry);
  const { pagesChecked: routesChecked, pagesTried: routesTried } = gateCounts(report);
  const written = { ...report, summary: { ...report.summary, routesChecked, routesTried }, siteWide: entries.length > 0 ? entries : undefined };
  return JSON.stringify(ReportSchema.parse(written), null, 2) + '\n';
}
