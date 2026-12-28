/**
 * The Overview tab, one block per question and in a fixed order (D320): did it pass (health), what the reviewing agent sums up (D541), what to fix first, how this run was
 * set up, what the problems are by kind and by route, whether a secret leaked (on a green run straight after the health block,
 * D364), what limited the run, whether an AI looked.
 * The setup stands right after the fix list, so that it is found, and before the two tables of counts, which can fill a screen.
 * Each block is its own function, in `overview-*.ts` and `run-setup.ts`; this file puts them in order and keeps the three panels
 * no other tab shows (warnings, new routes, impact).
 */
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { aiLeads, aiSuggestions } from './overview-ai';
import { judgedNames } from './overview-explain';
import { healthBlock } from './overview-health';
import { adviceLine, fixList, kindTable } from './overview-fix';
import { aiSummary } from './overview-summary';
import { limitsBlock } from './overview-limits';
import { aiStatus, secretCallout } from './overview-run';
import { siteBlock } from './overview-site';
import { panel, verdictOf } from './parts';
import { runSetup } from './run-setup';
import { siteProblems } from '../site-wide';

export { aiStatus, aiSuggestions, fixList, healthBlock, kindTable, limitsBlock, runSetup, secretCallout };
export { OVERVIEW_ROUTES } from './overview-fix';

function impactPanel(impact: NonNullable<Report['impact']>): string {
  const reasons = Object.entries(impact.reason)
    .map(([spec, files]) => `<li>${e(spec)}: ${files.map((f) => `<code>${e(f)}</code>`).join(', ')}</li>`)
    .join('');
  const escalations = impact.escalations.length ? `<ul>${impact.escalations.map((x) => `<li>${e(x.rule)}: <code>${e(x.file)}</code> ${e(x.detail)}</li>`).join('')}</ul>` : '';
  return panel('Impact', `<p>${impact.escalated ? 'Escalated: all specs run.' : `${e(impact.affected.length)} spec(s) affected.`}</p><ul>${reasons}</ul>${escalations}`, { hint: COPY.hint.impact });
}

export function renderOverview(ctx: PageCtx): string {
  const { report } = ctx;
  // On a green run the list below is suggestions and can fill the page; a leaked secret must still be on the first screen, so its callout
  // follows the health block there (D364). On a failing run it keeps its place after the kinds.
  const callout = secretCallout(ctx);
  const green = verdictOf(report).cls === 'pass';
  // the strongest AI suggestions stand before the Should fix list when nothing must be fixed, else under the list
  const ai = aiSuggestions(ctx);
  const leads = aiLeads(ctx);
  // the causes of many pages lead the fixes, which then leave those problems out (D562)
  const site = siteProblems(report, ctx.groups);
  const above = new Set(site.map((problem) => problem.group));
  const fixes = [siteBlock(site), ...(leads ? [ai] : []), fixList(ctx, above), adviceLine(ctx), judgedNames(report), ...(leads ? [] : [ai])];
  const parts = [healthBlock(ctx), ...(green ? [callout] : []), aiSummary(ctx), ...fixes, runSetup(ctx), kindTable(ctx), ...(green ? [] : [callout]), limitsBlock(ctx), aiStatus(ctx)];
  if (report.warnings.length > 0) parts.push(panel('Warnings', `<ul>${report.warnings.map((w) => `<li>${e(w)}</li>`).join('')}</ul>`, { hint: COPY.hint.warnings }));
  if (report.newRoutes.length > 0) parts.push(panel('New routes', `<ul>${report.newRoutes.map((r) => `<li><code>${e(r)}</code></li>`).join('')}</ul>`, { hint: COPY.hint.newRoutes }));
  if (report.impact) parts.push(impactPanel(report.impact));
  return parts.filter((part) => part !== '').join('\n');
}
