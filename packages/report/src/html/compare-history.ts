/**
 * The history on the Compare tab: a table of up to 20 runs with the result, Must fix, Should fix and the median LCP, and a small line
 * of the median LCP with a text equivalent. This run is marked with a word, a bold row and a diamond. A run with no median LCP is a
 * blank in the table and a gap in the line, never a zero. Every text is a report's text and is escaped.
 */
import { checkedWords } from '../coverage-words';
import { escapeHtml as e } from '../escape';
import { oldestFirst, type ChartData } from './chart-data';
import { medianBlock, pageBlock, problemsBlock } from './chart-panel';
import { COPY } from './copy';
import { HISTORY_MAX, type HistoryPoint } from './extras';
import { fmtCollected, fmtMs, scrollTable } from './parts';
import { sparkline } from './spark';

const FIGURE_WIDTH = 240;
const FIGURE_HEIGHT = 56;

/** `withChecked`: the table has the column of what each run was asked to check. */
function row(p: HistoryPoint, withChecked: boolean): string {
  const h = COPY.compare.history;
  const lcp = p.medianLcpMs === null ? `<span class="muted">${e(h.notMeasured)}</span>` : e(fmtMs(p.medianLcpMs));
  const mark = p.current ? ` <b class="cmp-this" data-part="cmp-this">${e(h.thisRun)}</b>` : '';
  const checked = !withChecked ? '' : `<td>${p.checked === undefined ? `<span class="muted">${e(h.notRecorded)}</span>` : e(checkedWords(p.checked))}</td>`;
  return `<tr${p.current ? ' data-current="1"' : ''}><th scope="row">${e(fmtCollected(p.startedAt))} <code>${e(p.ref)}</code>${mark}</th><td>${e(COPY.compare.verdict[p.verdict])}</td><td class="n">${e(p.must)}</td><td class="n">${e(p.should)}</td><td class="n">${lcp}</td>${checked}</tr>`;
}

/** The line of the median LCP: the figure with its words, or the one line that says there is none. */
function figure(points: readonly HistoryPoint[]): string {
  const h = COPY.compare.history;
  const values = points.map((p) => p.medianLcpMs);
  const known = values.filter((v): v is number => v !== null);
  if (known.length === 0) return `<p class="muted" data-part="cmp-figure-none">${e(h.figureNone)}</p>`;
  const words = values.map((v, i) => `${v === null ? h.notMeasured : fmtMs(v)}${points[i]?.current === true ? ` (${h.figureThis})` : ''}`);
  const caption = h.figure(points.length, fmtMs(Math.min(...known)), fmtMs(Math.max(...known)));
  const svg = sparkline(values, { width: FIGURE_WIDTH, height: FIGURE_HEIGHT, label: h.figureText(words), current: points.findIndex((p) => p.current) });
  return `<figure class="cmp-figure" data-part="cmp-figure">${svg}<figcaption class="muted">${e(caption)}</figcaption></figure>`;
}

/**
 * The history panel, or `''` when there is no run to put beside this one (a table of this run alone says nothing). `charts` adds the
 * chart blocks above the table (problems, median load time) and, after the panel, one page over the runs with a table of its own.
 */
export function historyPanel(history: readonly HistoryPoint[], cut: boolean, charts: ChartData | null = null): string {
  const h = COPY.compare.history;
  if (history.length < 2) return '';
  const points = oldestFirst(history);
  const withChecked = points.some((p) => p.checked !== undefined);
  const checkedHead = withChecked ? `<th scope="col">${e(h.cols.checked)}</th>` : '';
  const head = `<tr><th scope="col">${e(h.cols.run)}</th><th scope="col">${e(h.cols.verdict)}</th><th scope="col" class="n">${e(h.cols.must)}</th><th scope="col" class="n">${e(h.cols.should)}</th><th scope="col" class="n">${e(h.cols.lcp)}</th>${checkedHead}</tr>`;
  const table = `<table class="m cmp-history"><caption>${e(h.caption(points.length))}</caption><thead>${head}</thead><tbody>${[...points].reverse().map((p) => row(p, withChecked)).join('')}</tbody></table>`;
  const note = cut ? `<p class="muted" data-part="cmp-history-cut">${e(h.cut(HISTORY_MAX))}</p>` : '';
  const above = `${problemsBlock(charts)}${figure(points)}${medianBlock(charts)}`;
  return `<section data-part="cmp-history" aria-labelledby="h-cmp-history"><h2 id="h-cmp-history">${e(h.title)}</h2><p data-part="hint">${e(h.hint)}</p>${above}${scrollTable(h.title, table)}${note}</section>${pageBlock(charts)}`;
}
