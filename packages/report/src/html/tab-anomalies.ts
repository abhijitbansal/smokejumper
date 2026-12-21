/**
 * The Anomalies tab: first what happened (one sentence per state of `analysisState`, with what ran by itself and what did not),
 * then what the scan of the code flagged (D406), then the anomalies an agent attached with `analyze --ingest`. An anomaly is an
 * AI item (`data-ai-item`) with its own words for importance and confidence, never a level chip (Fable F27); a flagged item of
 * the scan is not an AI item.
 */
import type { AnalysisItem, Report } from '@smokejumper/core';
import { analysisState, type AnalysisState } from '../classify';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { isRunPath, panel, scrollTable } from './parts';

type Analysis = NonNullable<Report['analysis']>;
type Stats = NonNullable<Report['analysisStats']>;

/** How many flagged items the table lists; `report.json` is input, so this is not left to the writer. */
const ITEMS_SHOWN = 100;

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

/** Why the report holds no scan, from the page passes of the run and the request logs that were read. */
function whyNotScanned({ report, extras }: PageCtx): string {
  const { why } = COPY.anomalies;
  const passes = report.pages.filter((page) => page.kind === 'page');
  if (passes.length === 0) return why.noPages;
  if (passes.every((page) => page.skipped !== undefined)) return why.allSkipped;
  const logged = passes.some((page) => page.skipped === undefined && page.requestLog !== undefined);
  return !logged || extras.network?.pages.length === 0 ? why.noLog : why.missing;
}

/** What the numbers were measured against, or why against nothing. */
function comparedLine({ comparedWith, compareNote }: Stats): string {
  if (comparedWith !== undefined) return `<p class="muted">${e(COPY.anomalies.compared(comparedWith))}</p>`;
  return compareNote === undefined ? '' : `<p class="muted">${e(COPY.anomalies.notCompared(compareNote))}</p>`;
}

/** The state of the analysis, what the scan compared, what ran by itself and what an AI would look at. */
function statePanel(ctx: PageCtx): string {
  const { report } = ctx;
  const state = analysisState(report);
  const stats = report.analysisStats;
  const facts =
    stats === undefined
      ? state === 'not-computed'
        ? `<p data-part="analysis-why">${e(whyNotScanned(ctx))}</p>`
        : ''
      : `<p class="muted">${e(COPY.anomalies.passes(stats.passes))}</p>${comparedLine(stats)}`;
  const { who, looks, ai, difference } = COPY.anomalies;
  const how = [who, looks, ai, difference].map((line) => `<li>${e(line)}</li>`).join('');
  const body = `<div data-part="analysis" data-state="${state}"><p><strong>${e(sentenceOf(state, report))}</strong></p>${facts}<ul class="how">${how}</ul></div>`;
  return panel(COPY.anomalies.title, body, { hint: COPY.hint.analysisStatus });
}

/** The plain name of a kind of item; a kind this version does not know is shown as it is. */
const kindName = (kind: string): string => (Object.hasOwn(COPY.anomalies.kind, kind) ? COPY.anomalies.kind[kind as keyof typeof COPY.anomalies.kind] : kind);

/** An `outlier-*` item is measured against this run, every other one against the earlier run. */
function against(kind: string, comparedWith: string | undefined): string {
  if (kind === 'outlier-latency') return COPY.anomalies.sameRequest;
  if (kind.startsWith('outlier-')) return COPY.anomalies.otherPages;
  return comparedWith === undefined ? COPY.anomalies.anEarlierRun : COPY.anomalies.earlierRun(comparedWith);
}

function itemRow(item: AnalysisItem, comparedWith: string | undefined): string {
  return `<tr data-part="scan-item" data-kind="${e(item.kind)}"><td class="review-text">${e(kindName(item.kind))}</td><td class="review-text"><code>${e(item.route)}</code></td><td class="nowrap">${e(item.viewport)} px</td><td class="review-text">${e(item.message)}</td><td class="review-text">${e(against(item.kind, comparedWith))}</td></tr>`;
}

function itemsTable(items: readonly AnalysisItem[], comparedWith: string | undefined): string {
  const { column, itemsTitle } = COPY.anomalies;
  const head = [column.what, column.page, column.width, column.measured, column.against].map((name) => `<th scope="col">${e(name)}</th>`).join('');
  const rows = items.map((item) => itemRow(item, comparedWith)).join('');
  return scrollTable(itemsTitle, `<table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`);
}

/** What the scan flagged, one row per item; a report that holds the count only says how to get the rows. Empty with nothing flagged. */
function scanSection(stats: Stats): string {
  if (stats.flags === 0) return '';
  const items = (stats.items ?? []).slice(0, ITEMS_SHOWN);
  const { itemsTitle, hints, words, countOnly, firstOf } = COPY.anomalies;
  const left = items.length > 0 && stats.flags > items.length ? `<p class="muted">${e(firstOf(items.length, stats.flags))}</p>` : '';
  const list = items.length === 0 ? `<p>${e(countOnly)}</p>` : `${itemsTable(items, stats.comparedWith)}${left}<p class="muted">${e(words)}</p>`;
  return panel(itemsTitle, `<p>${e(hints)}</p>${list}`, { hint: COPY.hint.scanItems });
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

/** Anomalies: what happened, then what the scan flagged, then the analysis of `analyze --ingest` when there is one. */
export function renderAnomalies(ctx: PageCtx): string {
  const { report } = ctx;
  const scan = report.analysisStats === undefined ? '' : scanSection(report.analysisStats);
  return [statePanel(ctx), scan, report.analysis ? anomaliesSection(report.analysis) : ''].filter((part) => part !== '').join('\n');
}
