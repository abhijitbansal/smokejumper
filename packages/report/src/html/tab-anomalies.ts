import type { Report } from '@smokejumper/core';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import { isRunPath, panel, scrollTable } from './parts';

type Analysis = NonNullable<Report['analysis']>;

/** A cite is a flag id of the pack (`F3`) or a file of the run, relative to it; only a plain run path becomes a link. */
const citeLink = (cite: string): string => (!/^F\d+$/.test(cite) && isRunPath(cite) ? `<a href="${relativeHref(cite)}">${e(cite)}</a>` : e(cite));

/** The advisory analysis an agent attached with `analyze --ingest` (D269): one row per anomaly, never counted in the verdict. Same cell classes as the review table. */
function anomaliesSection(analysis: Analysis): string {
  const { model, harness } = analysis.reviewer;
  const who = model !== undefined && harness !== undefined ? `${e(model)} (${e(harness)})` : e(model ?? harness ?? 'an agent');
  const against = analysis.compare === null ? 'not compared with an earlier run' : `compared with <code>${e(analysis.compare)}</code>`;
  const intro = `<p class="muted">Advisory only; never gating.</p><p class="muted">Analysis of the network and performance statistics of this run by ${who}, attached ${e(analysis.ingestedAt)}; ${against}.</p>`;
  const found = analysis.anomalies;
  if (found.length === 0) return panel('Anomalies (advisory)', `${intro}<p>The analysis found no anomalies.</p>`);
  const rows = found
    .map((a) => {
      const kind = `${e(a.kind)} · ${e(a.severity)} · ${e(a.confidence)} conf · ${a.viewport === undefined ? 'all widths' : `${e(a.viewport)} px`}`;
      return `<tr><td class="nowrap"><code>${e(a.route)}</code></td><td class="nowrap">${kind}</td><td class="review-text">${e(a.title)}</td><td class="review-text">${e(a.evidence)}<p>Suggestion: ${e(a.suggestion)}</p></td><td class="review-text">${a.cites.map(citeLink).join(' · ')}</td></tr>`;
    })
    .join('');
  const table = `<table><caption>${found.length === 1 ? '1 anomaly' : `${e(found.length)} anomalies`}</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Evidence</th><th scope="col">Cites</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('Anomalies (advisory)', `${intro}${scrollTable('Anomalies table', table)}`);
}

/** The empty state names the command that makes an analysis, so the tab is never a dead end. */
const NO_ANALYSIS = panel(
  'Anomalies',
  '<p>No analysis is attached to this run.</p><p class="muted">Run <code>smokejumper analyze</code> to compute the statistics of this run and write a pack for your coding agent; <code>smokejumper analyze --ingest &lt;file&gt;</code> attaches its answer here. Advisory only; never gating.</p>',
);

/** Anomalies: the analysis of `analyze --ingest`, or the command that makes one. */
export function renderAnomalies(ctx: PageCtx): string {
  return ctx.report.analysis ? anomaliesSection(ctx.report.analysis) : NO_ANALYSIS;
}
