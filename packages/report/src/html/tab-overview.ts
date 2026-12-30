/**
 * The Overview tab, one block per question and in a fixed order (D320): did it pass (health), what the reviewing agent sums up (D541), what to fix
 * first, and what can wait: the small polish of the AI review, the problems of every page that cost a visitor nothing, the advice. Then whether a
 * secret leaked (on a green run straight after the health block, D364) and what the run did not cover. How the run was set up, the counts and the
 * warnings are in the closed Run details. Each block is its own function, in `overview-*.ts` and `run-setup.ts`; this file puts them in order and
 * keeps the two panels no other tab shows (new routes, impact).
 */
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { judgedNames } from './overview-explain';
import { healthBlock } from './overview-health';
import { firstFixes } from '../first-fixes';
import { kindTable } from './overview-counts';
import { runDetails } from './overview-details';
import { adviceLine, fixList } from './overview-fix';
import { polishBlock } from './overview-polish';
import { aiSummary } from './overview-summary';
import { limitsBlock } from './overview-limits';
import { aiStatus, secretCallout } from './overview-run';
import { siteBlock } from './overview-site';
import { panel, verdictOf } from './parts';
import { runSetup } from './run-setup';

export { aiStatus, fixList, healthBlock, kindTable, limitsBlock, runSetup, secretCallout };
export { OVERVIEW_ROUTES } from './overview-counts';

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
  // follows the health block there (D364). On a failing run it stands after the fixes.
  const callout = secretCallout(ctx);
  const green = verdictOf(report).cls === 'pass';
  const first = firstFixes(ctx);
  const later = [polishBlock(ctx), siteBlock(first.siteRest), adviceLine(ctx, first), judgedNames(report)];
  const parts = [healthBlock(ctx), ...(green ? [callout] : []), aiSummary(ctx), fixList(ctx, first), ...later, ...(green ? [] : [callout]), limitsBlock(ctx), runDetails(ctx)];
  if (report.newRoutes.length > 0) parts.push(panel('New routes', `<ul>${report.newRoutes.map((r) => `<li><code>${e(r)}</code></li>`).join('')}</ul>`, { hint: COPY.hint.newRoutes }));
  if (report.impact) parts.push(impactPanel(report.impact));
  return parts.filter((part) => part !== '').join('\n');
}
