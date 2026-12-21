import type { Report } from '@smokejumper/core';
import { buildCtx, TAB_IDS, TAB_LABELS, type PageCtx, type Tab, type TabId } from './context';
import type { ReportExtras } from './extras';
import { renderShell, tabCounts } from './shell';
import { renderAnomalies } from './tab-anomalies';
import { renderCompare } from './tab-compare';
import { renderFindings } from './tab-findings';
import { renderNetwork } from './tab-network';
import { renderOverview } from './tab-overview';
import { renderPerformance } from './tab-performance';
import { renderReview } from './tab-review';
import { renderRoutes } from './tab-routes';

// `extras` reaches `ctx`; the tabs read what they need from it
const BODIES: Record<TabId, (ctx: PageCtx) => string> = {
  overview: renderOverview,
  findings: renderFindings,
  compare: renderCompare,
  routes: renderRoutes,
  performance: renderPerformance,
  network: renderNetwork,
  anomalies: renderAnomalies,
  review: renderReview,
};

/** Pure: the same report and extras give the same bytes; it reads no clock, file or environment. */
export function renderHtml(report: Report, extras: ReportExtras = {}): string {
  const ctx = buildCtx(report, extras);
  const counts = tabCounts(ctx);
  const tabs: Tab[] = TAB_IDS.map((id) => ({ id, label: TAB_LABELS[id], ...counts[id], body: BODIES[id](ctx) }));
  return renderShell(ctx, tabs);
}
