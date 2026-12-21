/**
 * The blocks of the Compare tab that hold the charts (D415): a title, a line of help, and a canvas with `role="img"` and a sentence
 * that sums it up. Each block is `hidden` in the markup, because a canvas is empty without the chart script, which shows them. The
 * tables of the tab stay and hold the same numbers. Every text is a report's text and is escaped.
 */
import { escapeHtml as e } from '../escape';
import { chartData, type ChartData, type ChartPair, type ChartPairs } from './chart-data';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { runWidths } from './perf-slow';

/** What this page draws, or null: then it has no chart block, data, style or script. */
export const chartsOf = (ctx: PageCtx): ChartData | null => chartData(ctx.extras.compare, runWidths(ctx.report), ctx.report.run.screens);

const chart = (kind: string, title: string, hint: string, label: string, extra = ''): string =>
  `<div class="sj-chart"><h3>${e(title)}</h3><p class="muted">${e(hint)}</p>${extra}<div class="sj-plot"><canvas data-chart="${e(kind)}" role="img" aria-label="${e(label)}"></canvas></div></div>`;

const holder = (body: string, attrs = ''): string => `<div class="sj-charts" data-chart-holder${attrs} hidden>${body}</div>`;

const sentence = (text: string): string => `<p class="muted" data-part="cmp-chart-none">${e(text)}</p>`;

function pairChart(kind: 'time' | 'size', rows: readonly ChartPair[]): string {
  const c = COPY.compare.charts;
  const title = kind === 'time' ? c.time : c.size;
  const said = rows.map((r) => c.pairText(`${r.name} ${r.where}`, r.beforeText, r.nowText, c.change[r.change]));
  return chart(kind, title, c.pairsHint, c.pairsText(title, said));
}

/** The chart of size of one comparison, or its sentence; a cut list says so, and then nothing claims that no size changed. */
function sizePart(pairs: ChartPairs): string {
  const c = COPY.compare.charts;
  const cut = pairs.sizeCut ? `<p class="muted" data-part="cmp-chart-cut">${e(c.sizeCut)}</p>` : '';
  if (pairs.size.length > 0) return `${pairChart('size', pairs.size)}${cut}`;
  return pairs.sizeCompared && !pairs.sizeCut ? sentence(c.noneSize) : cut;
}

/** The before-and-now charts of one comparison: a measure that did not change has one sentence and no empty chart. */
export function pairsBlock(pairs: ChartPairs | undefined, at: number): string {
  if (pairs === undefined) return '';
  const c = COPY.compare.charts;
  if (pairs.time.length === 0 && pairs.size.length === 0) return holder(sentence(c.none));
  const time = pairs.time.length > 0 ? pairChart('time', pairs.time) : sentence(c.noneTime);
  return holder(`${time}${sizePart(pairs)}`, ` data-run="${e(at)}"`);
}

export function problemsBlock(data: ChartData | null): string {
  if (data === null || data.runs.length === 0) return '';
  const c = COPY.compare.charts;
  const now = data.runs.find((r) => r.current) ?? data.runs.at(-1);
  const unfinished = data.runs.filter((r) => r.tick.includes(c.unfinished)).length;
  return holder(chart('problems', c.problems, c.problemsHint, c.problemsText(data.runs.length, now?.must ?? 0, now?.should ?? 0, unfinished)));
}

export function medianBlock(data: ChartData | null): string {
  if (data === null || data.runs.every((r) => r.lcp === null)) return '';
  const c = COPY.compare.charts;
  return holder(chart('median', c.median, c.medianHint, c.medianText(data.runs.map((r) => r.lcpText))));
}

/** One page over the runs: the list of pages and measures, the chart of the chosen one, and its numbers as a table. */
export function pageBlock(data: ChartData | null): string {
  const first = data?.trends[0];
  if (data === null || first === undefined) return '';
  const c = COPY.compare.charts;
  const options = data.trends.map((t, i) => `<option value="${e(i)}">${e(t.title)}</option>`).join('');
  const pick = `<p class="sj-pick"><label for="cmp-page-pick">${e(c.pageLabel)}</label><select data-chart-select id="cmp-page-pick">${options}</select></p>`;
  const body = chart('page', c.page, c.pageHint, first.text, pick);
  return holder(`${body}<details class="sj-numbers"><summary>${e(c.numbers)}</summary><div class="scroll" data-chart-table></div></details>`);
}
