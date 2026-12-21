/**
 * The trends at the top of the Performance tab (v0.4): the pages that are out of line with their own history first, then the rest, each
 * with its metric, a small line of its last values, the median of the earlier runs and this run's value in words. A page needs 3 earlier
 * runs to be listed (the CLI decides that and cuts the list to 20). A null value is a gap in the line. Without `extras.compare` there is
 * no section; with it and no trend there is one line that says so. Every text is a report's text and is escaped.
 */
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { TRENDS_MAX, type PageTrend } from './extras';
import { fmtBytes, fmtMs, panel } from './parts';
import { sparkline } from './spark';
import { runWidths } from './perf-slow';

const SPARK_WIDTH = 120;
const SPARK_HEIGHT = 28;
const CLS_DECIMALS = 3;
/** out of line first: slower, then faster, then the pages that are in line */
const ORDER: Record<PageTrend['state'], number> = { slower: 0, faster: 1, steady: 2 };

/** A value in the unit of its metric: time in seconds or milliseconds, weight in KB or MB, and the layout shift as a bare number. */
function valueOf(metric: PageTrend['metric'], n: number): string {
  if (metric === 'transfer') return fmtBytes(n);
  return metric === 'cls' ? String(Number(n.toFixed(CLS_DECIMALS))) : fmtMs(n);
}

function row(t: PageTrend, widths: readonly number[], screens: PageCtx['report']['run']['screens']): string {
  const w = COPY.compare.trends;
  const where = COPY.widths([t.viewport], widths, screens);
  const words = t.values.map((v) => (v === null ? COPY.compare.page.notMeasured : valueOf(t.metric, v)));
  const line = sparkline(t.values, { width: SPARK_WIDTH, height: SPARK_HEIGHT, label: w.line(words), current: t.values.length - 1 });
  const sentence = w.sentence(w.metric[t.metric], valueOf(t.metric, t.current), valueOf(t.metric, t.median), t.state);
  return `<li data-trend="${e(`${t.path}@${t.viewport}`)}" data-metric="${e(t.metric)}" data-state="${e(t.state)}"><div class="tr-head"><code>${e(t.path)}</code>${where === '' ? '' : ` <span class="muted">${e(where)}</span>`} <b>${e(w.metric[t.metric])}</b> <span class="tr-state tr-state-${t.state}">${e(w.state[t.state])}</span></div><div class="tr-body">${line}<p>${e(sentence)}</p></div></li>`;
}

/** The trends panel, or `''` when the render has no comparison at all. */
export function trendsPanel(ctx: PageCtx): string {
  const { compare } = ctx.extras;
  if (compare === undefined) return '';
  const w = COPY.compare.trends;
  const trends = compare.trends.slice(0, TRENDS_MAX).filter((t) => t.state in ORDER);
  if (trends.length === 0) return `<div data-part="perf-trends">${panel(w.title, `<p>${e(w.none)}</p>`, { hint: w.hint })}</div>`;
  const widths = runWidths(ctx.report);
  const sorted = trends.map((t, i) => ({ t, i })).sort((a, b) => ORDER[a.t.state] - ORDER[b.t.state] || a.i - b.i).map((x) => x.t);
  const left = Math.max(compare.trendsTotal, trends.length) - trends.length;
  const more = left > 0 ? `<p class="muted">${e(w.more(left))}</p>` : '';
  return `<div data-part="perf-trends">${panel(w.title, `<ul class="trends">${sorted.map((t) => row(t, widths, ctx.report.run.screens)).join('')}</ul>${more}`, { hint: w.hint })}</div>`;
}
