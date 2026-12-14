import type { Report } from '@smokejumper/core';
import { buildCtx, TAB_IDS, TAB_LABELS, type PageCtx, type Tab, type TabId } from './context';
import type { ReportExtras } from './extras';
import { legacyAnomalies, legacyFindings, legacyOverview, legacyPerformance, legacyReview, legacyRoutes } from './legacy';
import { renderShell, tabCounts } from './shell';

const NO_NETWORK_SUMMARY = '<p class="muted">No request-log summary in this report.</p>';

// `extras` reaches `ctx` and no body reads it yet: the tab tasks of the redesign (v0.2 P6) take it from here
const BODIES: Record<TabId, (ctx: PageCtx) => string> = {
  overview: legacyOverview,
  findings: legacyFindings,
  routes: legacyRoutes,
  performance: legacyPerformance,
  network: () => NO_NETWORK_SUMMARY,
  anomalies: legacyAnomalies,
  review: legacyReview,
};

/** Pure: the same report and extras give the same bytes; it reads no clock, file or environment. */
export function renderHtml(report: Report, extras: ReportExtras = {}): string {
  const ctx = buildCtx(report, extras);
  const counts = tabCounts(ctx);
  const tabs: Tab[] = TAB_IDS.map((id) => ({ id, label: TAB_LABELS[id], ...counts[id], body: BODIES[id](ctx) }));
  return renderShell(ctx, tabs);
}
