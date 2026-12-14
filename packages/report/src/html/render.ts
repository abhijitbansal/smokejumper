import type { Report } from '@smokejumper/core';
import { buildCtx, TAB_IDS, TAB_LABELS, type PageCtx, type Tab, type TabId } from './context';
import type { ReportExtras } from './extras';
import { legacyAnomalies, legacyReview } from './legacy';
import { renderShell, tabCounts } from './shell';
import { renderFindings } from './tab-findings';
import { renderOverview } from './tab-overview';
import { renderPerformance } from './tab-performance';
import { renderRoutes } from './tab-routes';

const NO_NETWORK_SUMMARY = '<p class="muted">No request-log summary in this report.</p>';

// `extras` reaches `ctx`; the Overview reads it so far, and the other tab tasks of the redesign (v0.2 P6) take it from here
const BODIES: Record<TabId, (ctx: PageCtx) => string> = {
  overview: renderOverview,
  findings: renderFindings,
  routes: renderRoutes,
  performance: renderPerformance,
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
