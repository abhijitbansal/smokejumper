import type { Report } from '@smokejumper/core';
import { groupFindings, type FindingGroup } from '../groups';
import type { ReportExtras } from './extras';
import { shownReport } from './shown';

/** The tabs in the order of the index; each id is also the id of its section. */
export const TAB_IDS = ['overview', 'findings', 'compare', 'routes', 'performance', 'network', 'anomalies', 'review'] as const;
export type TabId = (typeof TAB_IDS)[number];

export const TAB_LABELS: Record<TabId, string> = {
  overview: 'Overview',
  findings: 'Findings',
  compare: 'Compare',
  routes: 'Routes',
  performance: 'Performance',
  network: 'Network',
  anomalies: 'Anomalies',
  review: 'Review',
};

/** What every tab renderer reads: the report, the extras the CLI added, and the findings grouped once. */
export interface PageCtx {
  report: Report;
  extras: ReportExtras;
  /** `groupFindings(report.findings)` */
  groups: FindingGroup[];
}

export function buildCtx(report: Report, extras: ReportExtras): PageCtx {
  const read = shownReport(report);
  return { report: read, extras, groups: groupFindings(read.findings) };
}

export interface Tab {
  id: TabId;
  label: string;
  /** the number in the tab; null for none */
  count: number | null;
  /** the phrase the tab shows for its count, number included, from `COPY.shell.tab` (such as "9 must fix"); with none, the tab shows `count` alone */
  countLabel?: string;
  /** the count in full words for a screen reader, when `countLabel` is a short form of it; it starts with the tab's label, so the name holds the visible words */
  countName?: string;
  body: string;
}
