/**
 * The closed "Run details" of the Overview: how the run was set up, the counts, whether an AI looked, and the warnings. A reader who
 * wants to know what to fix does not need them, so they take one line. Print opens it (`css.ts`), and so does `#run-setup` (`script.ts`).
 */
import { escapeHtml as e } from '../escape';
import { groupedWarnings, type WarningGroup } from '../warnings';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { kindTable } from './overview-counts';
import { aiStatus } from './overview-run';
import { panel } from './parts';
import { runSetup } from './run-setup';

function warningItem({ first, others }: WarningGroup): string {
  if (others.length === 0) return `<li>${e(first)}</li>`;
  const list = others.map((other) => `<li>${e(other)}</li>`).join('');
  return `<li>${e(first)} <details class="also"><summary>${e(COPY.overview.moreAlikeWarnings(others.length))}</summary><ul>${list}</ul></details></li>`;
}

function warningsPanel(groups: readonly WarningGroup[]): string {
  return groups.length === 0 ? '' : panel('Warnings', `<ul>${groups.map(warningItem).join('')}</ul>`, { hint: COPY.hint.warnings });
}

export function runDetails(ctx: PageCtx): string {
  const warnings = groupedWarnings(ctx.report.warnings);
  const summary = `<summary><b>${e(COPY.overview.detailsTitle)}</b> <span class="muted">${e(COPY.overview.detailsHold(warnings.length))}</span></summary>`;
  const parts = [runSetup(ctx), kindTable(ctx), aiStatus(ctx), warningsPanel(warnings)].filter((part) => part !== '');
  return `<details data-part="details">${summary}${parts.join('\n')}</details>`;
}
