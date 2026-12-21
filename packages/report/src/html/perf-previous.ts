/**
 * The change since the previous run, at the top of the Performance tab (D337): the run it was compared with, how many pages
 * got slower or heavier than the limits, and one row for each of those (at most 20; the CLI cuts the list). A page that did not
 * get worse has no row: a row per page pass would put the tab of a 300-route crawl over its size budget. Without
 * `extras.previous` there is no section at all.
 */
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { metricWords } from './compare-lists';
import { COMPARE_LIST_MAX, type PreviousPage, type PreviousRun } from './extras';
import { fmtBytes, panel } from './parts';
import { runWidths, secs } from './perf-slow';

/** The flagged changes of a page in words: `LCP 2.1 s, up 0.6 s; transfer 1.4 MB, up 380 KB`. A change that no flag names is left out. */
function changesOf(page: PreviousPage): string {
  const parts: string[] = [];
  if (page.flags.includes('regression-lcp') && page.lcpMs !== null) parts.push(COPY.performance.previousLcp(secs(page.lcpMs.current), secs(page.lcpMs.delta)));
  if (page.flags.includes('regression-transfer') && page.transferBytes !== null) parts.push(COPY.performance.previousTransfer(fmtBytes(page.transferBytes.current), fmtBytes(page.transferBytes.delta)));
  return parts.join('; ');
}

function rowOf(page: PreviousPage, widths: readonly number[], screens: PageCtx['report']['run']['screens']): string {
  const where = COPY.widths([page.viewport], widths, screens);
  return `<li data-previous-page="${e(`${page.path}@${page.viewport}`)}" data-worse><code>${e(page.path)}</code>${where === '' ? '' : ` <span class="muted">${e(where)}</span>`} ${e(changesOf(page))}</li>`;
}

function comparison(previous: Extract<PreviousRun, { ref: string }>, ctx: PageCtx): string {
  const { run } = ctx.report;
  const widths = runWidths(ctx.report);
  const lead = COPY.performance.previousRun(previous.ref, previous.how, run.command ?? run.mode);
  const summary = COPY.performance.previousSummary({ compared: previous.compared, worse: previous.worseTotal, newPages: previous.newPages, gonePages: previous.gonePages });
  const rows = previous.worse.length === 0 ? '' : `<ul class="slowlist">${previous.worse.map((page) => rowOf(page, widths, run.screens)).join('')}</ul>`;
  const more = previous.worseTotal > previous.worse.length ? `<p>${e(COPY.performance.previousMore(previous.worseTotal - previous.worse.length))}</p>` : '';
  const faster = fasterRows(previous.ref, ctx);
  const hint = faster === '' ? COPY.hint.previous : COPY.hint.previousFaster;
  return `<div data-part="perf-previous">${panel(COPY.performance.previousTitle, `<p>${e(lead)}</p><p>${e(summary)}</p>${rows}${more}${faster}`, { hint })}</div>`;
}

/**
 * The pages that got faster, under the slower ones: from the comparison that is against the same run as the panel, so the two lists
 * speak of one run. A page row has the words of the Compare tab. No such comparison, no list; one with no faster page says so in a line.
 */
function fasterRows(ref: string, ctx: PageCtx): string {
  const run = ctx.extras.compare?.runs.find((r) => r.ref === ref);
  if (run === undefined) return '';
  const rows = run.faster.rows.slice(0, COMPARE_LIST_MAX);
  const total = Math.max(run.faster.total, rows.length);
  const title = `<h3 class="sub">${e(COPY.compare.trends.faster(total))}</h3>`;
  if (total === 0) return `<div data-part="perf-faster">${title}<p data-cmp-empty="faster">${e(COPY.compare.trends.fasterNone)}</p></div>`;
  const widths = runWidths(ctx.report);
  const whereOf = (width: number): string => COPY.widths([width], widths, ctx.report.run.screens);
  const items = rows.map((p) => `<li data-faster-page="${e(`${p.path}@${p.viewport}`)}"><code>${e(p.path)}</code>${whereOf(p.viewport) === '' ? '' : ` <span class="muted">${e(whereOf(p.viewport))}</span>`} ${e(metricWords(p, secs))}</li>`);
  const left = total - rows.length;
  const more = left > 0 ? `<p class="muted">${e(COPY.compare.lists.more(left))}</p>` : '';
  return `<div data-part="perf-faster">${title}<ul class="slowlist">${items.join('')}</ul>${more}</div>`;
}

/** The section, or `''` when the render has no `previous`. */
export function previousPanel(ctx: PageCtx): string {
  const previous = ctx.extras.previous;
  if (previous === undefined) return '';
  if ('none' in previous) {
    return `<div data-part="perf-previous-none">${panel(COPY.performance.previousTitle, `<p>${e(COPY.performance.previousNone[previous.none])}</p>`, { hint: COPY.hint.previous })}</div>`;
  }
  return comparison(previous, ctx);
}
