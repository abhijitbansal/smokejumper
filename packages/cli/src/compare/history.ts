import { HISTORY_MAX, TRENDS_MAX, type CheckedCounts, type HistoryPoint, type PageTrend } from '@smokejumper/report';
import { lcpGrew } from '../analyze/compare';
import { routesOf } from './coverage-routes';
import type { RunRec } from './record';

/** A trend needs this many earlier samples of the page at that width (design, section 4). */
export const TREND_SAMPLES = 3;
/** The Performance tab also lists the slowest pages; this many. */
export const TREND_SLOWEST = 5;

/** The median of numbers: the middle one, the mean of the middle two for an even count; null for none. */
export function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

const lcpOfRun = (rec: RunRec): number[] => rec.pages.filter((p) => p.kind === 'page' && !p.skipped && p.lcpMs !== null).map((p) => p.lcpMs as number);

/** What a run was asked to check (D419): the routes it loaded, and the flows and steps of the specs it ran where the run recorded them all. */
function checkedOf(rec: RunRec): CheckedCounts {
  const loaded = routesOf(rec);
  const size = { routes: loaded.size, sizes: new Set([...loaded.values()].flat().map((pass) => pass.viewport)).size };
  const asked = rec.asked;
  const ran = asked?.specs.filter((s) => s.run === 'yes') ?? [];
  if (asked === null || asked.more > 0 || ran.some((s) => s.cut === true)) return { ...size, flows: null, steps: null };
  const flows = rec.crawl ? [] : ran.flatMap((s) => s.flows);
  return { ...size, flows: flows.length, steps: flows.reduce((sum, flow) => sum + flow.steps.length, 0) };
}

/**
 * The runs of the history strip, oldest first, the current run last: at most `max` (20); `cut` when older runs were left out.
 * `earlier` comes newest first, as the scan gives it. Returns the runs too, for the trends.
 */
export function historyOf(now: RunRec, earlier: readonly RunRec[], max = HISTORY_MAX): { points: HistoryPoint[]; cut: boolean; chain: RunRec[] } {
  const all = [...earlier].reverse();
  const keep = all.slice(Math.max(0, all.length - (max - 1)));
  const chain = [...keep, now];
  const points = chain.map((rec): HistoryPoint => ({
    ref: rec.ref,
    startedAt: rec.startedAt,
    verdict: rec.verdict,
    must: rec.must,
    should: rec.should,
    medianLcpMs: medianOf(lcpOfRun(rec)),
    pages: rec.pageCount,
    checked: checkedOf(rec),
    current: rec === now,
  }));
  return { points, cut: keep.length < all.length, chain };
}

const pageId = (p: { route: string; path: string; viewport: number }): string => `${p.route}\n${p.path}\n${p.viewport}`;
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const STATE_ORDER = { slower: 0, faster: 1, steady: 2 } as const;

/** The LCP of each page pass of a run by identity; the first pass of a page wins. */
function lcpByPage(rec: RunRec): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of rec.pages) {
    if (p.kind === 'page' && !p.skipped && p.lcpMs !== null && !out.has(pageId(p))) out.set(pageId(p), p.lcpMs);
  }
  return out;
}

/**
 * The pages whose latest LCP is out of line with the earlier runs, and the 5 slowest of the pages that have a trend. `chain` is the
 * history, oldest first, `now` last; the values of a trend follow it, null where a run has no value. A page needs 3 earlier samples;
 * this run is compared with their median and analyze's limits, in both directions. Only LCP is held in report.json for all runs, so
 * only LCP has a trend. At most `TRENDS_MAX` are listed, slower first; `total` counts all.
 */
export function trendsOf(now: RunRec, chain: readonly RunRec[]): { trends: PageTrend[]; total: number } {
  const perRun = chain.map(lcpByPage);
  const latest = perRun.at(-1) ?? new Map<string, number>();
  const out: PageTrend[] = [];
  const done = new Set<string>();
  for (const p of now.pages) {
    const id = pageId(p);
    const current = latest.get(id);
    if (current === undefined || p.kind !== 'page' || p.skipped) continue;
    if (done.has(id)) continue;
    done.add(id);
    const values = perRun.map((m) => m.get(id) ?? null);
    const earlier = values.slice(0, -1).filter((v): v is number => v !== null);
    if (earlier.length < TREND_SAMPLES) continue;
    const median = Math.round(medianOf(earlier) as number);
    const up = lcpGrew({ current, previous: median, delta: current - median });
    const down = lcpGrew({ current: median, previous: current, delta: median - current });
    out.push({ route: p.route, path: p.path, viewport: p.viewport, metric: 'lcp', values, median, current, state: up ? 'slower' : down ? 'faster' : 'steady' });
  }
  const outOfLine = out.filter((t) => t.state !== 'steady');
  const slowest = [...out].sort((a, b) => b.current - a.current || byText(a.path, b.path) || a.viewport - b.viewport).slice(0, TREND_SLOWEST);
  const chosen = [...new Set([...outOfLine, ...slowest])];
  chosen.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.current - a.current || byText(a.path, b.path) || a.viewport - b.viewport);
  return { trends: chosen.slice(0, TRENDS_MAX), total: chosen.length };
}
