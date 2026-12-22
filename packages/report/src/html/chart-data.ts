/**
 * The numbers the charts of the Compare tab draw (D415), made from the same `CompareExtras` the tables are made from. Everything a
 * chart writes is settled here, in words and units: the chart script only lays it out. Pure; a value that is missing is null, never
 * zero, and every list is capped here too, so a hand-edited report cannot make the page large.
 */
import type { RunScreen } from '@smokejumper/core';
import { cut } from './compare-lists';
import { COPY } from './copy';
import { COMPARE_RUNS_MAX, HISTORY_MAX, TRENDS_MAX, type CompareExtras, type ComparePage, type ComparedRun, type HistoryPoint, type PageTrend } from './extras';
import { fmtBytes, fmtCollected, fmtMs } from './parts';

/** The screen sizes of the run, and their names when the report has them (D411). */
interface RunSizes {
  widths: readonly number[];
  screens: readonly RunScreen[] | undefined;
}
const whereOf = (width: number, sizes: RunSizes): string => COPY.widths([width], sizes.widths, sizes.screens);

/** The most pages a before-and-now chart shows: the ones that moved most. */
export const PAIRS_MAX = 10;
/** the longest name of a page in a chart: the canvas cuts it further, and the lists beside it hold it whole */
const NAME_MAX = 120;

const MS_PER_SECOND = 1000;
const BYTES_PER_MB = 1024 * 1024;
const DECIMALS = 3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/** `2026-12-03T09:05:…` */
const INSTANT = /^\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})/;
/** the longest time written on an axis when it is not an instant */
const RAW_TIME_MAX = 30;

export interface ChartRun {
  /** the label under its bar: the time, with `this run` and `did not finish` in words */
  tick: string;
  /** the full time, for the tooltip */
  when: string;
  must: number;
  should: number;
  current: boolean;
  /** the median load time in seconds */
  lcp: number | null;
  lcpText: string;
}

export interface ChartPair {
  name: string;
  /** the screen size, in the words of the lists */
  where: string;
  change: 'slower' | 'faster' | 'larger' | 'smaller';
  /** how far it moved, in words */
  by: string;
  before: number;
  now: number;
  beforeText: string;
  nowText: string;
}

export interface ChartPairs {
  /** when the run of `before` was made */
  when: string;
  time: ChartPair[];
  size: ChartPair[];
  sizeCompared: boolean;
  /** a list of pages was cut, the biggest change of load time first, so the chart of size can lack a page */
  sizeCut: boolean;
}

export interface ChartTrend {
  name: string;
  /** the name and the measure, as the list of pages writes them */
  title: string;
  /** the sentence of the chart, for a reader who cannot see it */
  text: string;
  metric: PageTrend['metric'];
  /** one value for each run of `runs` */
  values: Array<number | null>;
  texts: string[];
  median: number;
  medianText: string;
}

export interface ChartData {
  /** oldest first; empty when the history holds no other run */
  runs: ChartRun[];
  /** one for each comparison of the picker, in its order */
  pairs: ChartPairs[];
  trends: ChartTrend[];
}

/** Oldest first, by the time each run started (an ISO instant sorts as text); runs that started together keep their order. */
export function oldestFirst(points: readonly HistoryPoint[]): HistoryPoint[] {
  return points
    .slice(0, HISTORY_MAX)
    .map((point, index) => ({ point, index }))
    .sort((a, b) => (a.point.startedAt < b.point.startedAt ? -1 : a.point.startedAt > b.point.startedAt ? 1 : a.index - b.index))
    .map((entry) => entry.point);
}

const known = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const rounded = (n: number): number => Number(n.toFixed(DECIMALS));
const count = (n: number): number => (known(n) ? Math.round(n) : 0);

/** The time as an axis writes it, `3 Dec 09:05` (UTC, as the rest of the page). */
export function shortWhen(iso: string): string {
  const [, month, day, time] = INSTANT.exec(iso) ?? [];
  const name = MONTHS[Number(month) - 1];
  return name === undefined ? cut(iso, RAW_TIME_MAX) : `${Number(day)} ${name} ${time}`;
}

/** A value as the axis of its metric counts it: seconds, MB, milliseconds, or the bare layout shift. */
function onAxis(metric: PageTrend['metric'], raw: number): number {
  if (metric === 'transfer') return rounded(raw / BYTES_PER_MB);
  return metric === 'lcp' ? rounded(raw / MS_PER_SECOND) : rounded(raw);
}

export function metricText(metric: PageTrend['metric'], raw: number): string {
  if (metric === 'transfer') return fmtBytes(raw);
  return metric === 'cls' ? String(rounded(raw)) : fmtMs(raw);
}

function chartRun(p: HistoryPoint): ChartRun {
  const c = COPY.compare.charts;
  const marks = [p.current ? c.thisRun : '', p.verdict === 'INCOMPLETE' ? c.unfinished : ''].filter((mark) => mark !== '');
  const lcp = known(p.medianLcpMs) ? p.medianLcpMs : null;
  return {
    tick: [shortWhen(p.startedAt), ...marks].join(', '),
    when: fmtCollected(p.startedAt),
    must: count(p.must),
    should: count(p.should),
    current: p.current,
    lcp: lcp === null ? null : onAxis('lcp', lcp),
    lcpText: lcp === null ? COPY.compare.page.notMeasured : fmtMs(lcp),
  };
}

type Measured = 'lcp' | 'transfer';
const VALUE: Record<Measured, (side: ComparePage['now']) => number | null> = { lcp: (s) => s.lcpMs, transfer: (s) => s.transferBytes };

/** The pairs of one measure: the pages whose measure changed and has both values, the ones that moved most first, at most `PAIRS_MAX`. */
function pairsOf(pages: readonly ComparePage[], metric: Measured, sizes: RunSizes): ChartPair[] {
  const moved = new Map<string, { moved: number; pair: ChartPair }>();
  for (const page of pages) {
    const before = VALUE[metric](page.before);
    const now = VALUE[metric](page.now);
    if (!page.changed.includes(metric) || !known(before) || !known(now)) continue;
    const up = now > before;
    const change = metric === 'lcp' ? (up ? 'slower' : 'faster') : up ? 'larger' : 'smaller';
    const pair: ChartPair = {
      name: cut(page.path, NAME_MAX), where: whereOf(page.viewport, sizes), change, by: metricText(metric, Math.abs(now - before)),
      before: onAxis(metric, before), now: onAxis(metric, now), beforeText: metricText(metric, before), nowText: metricText(metric, now),
    };
    moved.set(`${page.path}@${page.viewport}`, { moved: Math.abs(now - before), pair });
  }
  const sorted = [...moved.entries()].sort(([a, x], [b, y]) => y.moved - x.moved || (a < b ? -1 : 1));
  return sorted.slice(0, PAIRS_MAX).map(([, entry]) => entry.pair);
}

function chartPairs(run: ComparedRun, sizes: RunSizes): ChartPairs {
  const pages = [...run.slower.rows, ...run.faster.rows];
  const size = run.transferCompared ? pairsOf(pages, 'transfer', sizes) : [];
  const sizeCut = run.transferCompared && [run.slower, run.faster].some((l) => l.total > l.rows.length);
  return { when: fmtCollected(run.startedAt), time: pairsOf(pages, 'lcp', sizes), size, sizeCompared: run.transferCompared, sizeCut };
}

/** The values of a trend end at this run, as the history does: lined up from the newest, with a null for a run it has no value for. */
function chartTrend(t: PageTrend, runs: number, sizes: RunSizes): ChartTrend {
  const own = t.values.slice(-runs);
  const raw = [...Array<null>(runs - own.length).fill(null), ...own].map((v) => (known(v) ? v : null));
  const c = COPY.compare.charts;
  const name = `${cut(t.path, NAME_MAX)} ${whereOf(t.viewport, sizes)}`;
  const metric = c.metric[t.metric];
  const texts = raw.map((v) => (v === null ? COPY.compare.page.notMeasured : metricText(t.metric, v)));
  const medianText = metricText(t.metric, t.median);
  return {
    name,
    title: `${name}, ${metric}`,
    text: c.pageText(name, metric, texts, medianText),
    metric: t.metric,
    values: raw.map((v) => (v === null ? null : onAxis(t.metric, v))),
    texts,
    median: onAxis(t.metric, t.median),
    medianText,
  };
}

/** What the charts draw, or null when there is nothing to draw: then the page carries no chart code at all. */
export function chartData(compare: CompareExtras | undefined, widths: readonly number[], screens?: readonly RunScreen[]): ChartData | null {
  const sizes: RunSizes = { widths, screens };
  if (compare === undefined) return null;
  const history = oldestFirst(compare.history);
  const runs = history.length < 2 ? [] : history.map(chartRun);
  const pairs = compare.runs.slice(0, COMPARE_RUNS_MAX).map((run) => chartPairs(run, sizes));
  const trends = runs.length === 0 ? [] : compare.trends.slice(0, TRENDS_MAX).map((t) => chartTrend(t, runs.length, sizes));
  const nothing = runs.length === 0 && trends.length === 0 && pairs.every((p) => p.time.length === 0 && p.size.length === 0);
  return nothing ? null : { runs, pairs, trends };
}
