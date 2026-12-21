/**
 * The Anomalies tab: first what happened (one sentence per state of `analysisState`, with who runs it and what it looks at), then
 * the anomalies an agent attached with `analyze --ingest`. An anomaly is an AI item (`data-ai-item`) with its own words for
 * importance and confidence, never a level chip (Fable F27).
 */
import type { Report } from '@smokejumper/core';
import { analysisState, type AnalysisState } from '../classify';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { isRunPath, panel, scrollTable } from './parts';

type Analysis = NonNullable<Report['analysis']>;

/** A cite is a flag id of the pack (`F3`) or a file of the run, relative to it; only a plain run path becomes a link. */
const citeLink = (cite: string): string => (!/^F\d+$/.test(cite) && isRunPath(cite) ? `<a href="${relativeHref(cite)}">${e(cite)}</a>` : e(cite));

function sentenceOf(state: AnalysisState, report: Report): string {
  switch (state) {
    case 'analysed':
      return COPY.analysis.analysed(report.analysis?.anomalies.length ?? 0);
    case 'flagged-not-asked':
      return COPY.analysis.flagged(report.analysisStats?.flags ?? 0);
    case 'nothing-odd':
      return COPY.analysis.nothingOdd;
    case 'not-computed':
      return COPY.analysis.notComputed;
  }
}

/** The state of the analysis, how many groups of numbers the code compared, who runs it and what it looks at. */
function statePanel(report: Report): string {
  const state = analysisState(report);
  const passes = report.analysisStats === undefined ? '' : `<p class="muted">${e(COPY.anomalies.passes(report.analysisStats.passes))}</p>`;
  const how = [COPY.anomalies.who, COPY.anomalies.looks, COPY.anomalies.difference].map((line) => `<li>${e(line)}</li>`).join('');
  const body = `<div data-part="analysis" data-state="${state}"><p><strong>${e(sentenceOf(state, report))}</strong></p>${passes}<ul class="how">${how}</ul></div>`;
  return panel(COPY.anomalies.title, body, { hint: COPY.hint.analysisStatus });
}

/** The advisory analysis an agent attached with `analyze --ingest` (D269): one row per anomaly, never counted in the verdict. Same cell classes as the review table. */
function anomaliesSection(analysis: Analysis): string {
  const { model, harness } = analysis.reviewer;
  const who = model !== undefined && harness !== undefined ? `${e(model)} (${e(harness)})` : e(model ?? harness ?? 'an agent');
  const against = analysis.compare === null ? 'not compared with an earlier run' : `compared with <code>${e(analysis.compare)}</code>`;
  const intro = `<p class="muted">Advisory only; never gating.</p><p class="muted">Analysis of the network and performance statistics of this run by ${who}, attached ${e(analysis.ingestedAt)}; ${against}.</p>`;
  const found = analysis.anomalies;
  if (found.length === 0) return panel('Anomalies (advisory)', `${intro}<p>The analysis found no anomalies.</p>`, { hint: COPY.hint.analysisItems });
  const rows = found
    .map((a) => {
      const kind = `${e(a.kind)} · ${e(a.severity)} · ${e(a.confidence)} conf · ${a.viewport === undefined ? 'all widths' : `${e(a.viewport)} px`}`;
      return `<tr data-ai-item="anomaly"><td class="nowrap"><code>${e(a.route)}</code></td><td class="nowrap">${kind}</td><td class="review-text">${e(a.title)}</td><td class="review-text">${e(a.evidence)}<p>Suggestion: ${e(a.suggestion)}</p></td><td class="review-text">${a.cites.map(citeLink).join(' · ')}</td></tr>`;
    })
    .join('');
  const table = `<table><caption>${found.length === 1 ? '1 anomaly' : `${e(found.length)} anomalies`}</caption><thead><tr><th scope="col" class="nowrap">Route</th><th scope="col" class="nowrap">Kind</th><th scope="col">Title</th><th scope="col">Evidence</th><th scope="col">Cites</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('Anomalies (advisory)', `${intro}${scrollTable('Anomalies table', table)}`, { hint: COPY.hint.analysisItems });
}

/** Anomalies: what happened, then the analysis of `analyze --ingest` when there is one. */
export function renderAnomalies(ctx: PageCtx): string {
  const { report } = ctx;
  return [statePanel(report), report.analysis ? anomaliesSection(report.analysis) : ''].filter((part) => part !== '').join('\n');
}
