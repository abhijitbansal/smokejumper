/**
 * Reference ranges and the cells that draw a value against one. A range comes only from a real source (a spec's budget, a
 * perf finding that carries one, the config's page weight limit, the Core Web Vitals good limits); a metric with no source
 * has no band and no `H` flag. The mock's "0-2.0 MB" and "0-50" are not sources.
 */
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { flagBox, fmtBytes, fmtMs } from './parts';

/** The Core Web Vitals "good" limits: the only vitals that have a limit here. */
export const CWV_GOOD = { lcpMs: 2500, cls: 0.1 } as const;
export type MetricKey = 'lcpMs' | 'cls' | 'transferBytes' | 'requests';
export interface Reference {
  /** the top of the range; a value above it is out of range */
  max: number;
  source: 'budget' | 'config' | 'cwv';
}

const BYTES_PER_KB = 1024;
/** the band ends at 1/1.2 of the track, so a value just over the range still has room to its right */
const SCALE_HEADROOM = 1.2;
const PERCENT = 100;
const CLS_DECIMALS = 3;
const BUDGET_RULE: Record<MetricKey, string> = { lcpMs: 'budget-lcp', cls: 'budget-cls', transferBytes: 'budget-transfer', requests: 'budget-requests' };

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The limit a spec sets for a route, in the unit of the metric (bytes for the transfer). */
function specBudget(ctx: PageCtx, route: string, metric: MetricKey): number | null {
  for (const spec of ctx.extras.specs ?? []) {
    if (spec.route !== route || spec.budgets === undefined) continue;
    const { lcpMs, cls, transferKb, requests } = spec.budgets;
    const found = metric === 'lcpMs' ? lcpMs : metric === 'cls' ? cls : metric === 'requests' ? requests : isNumber(transferKb) ? transferKb * BYTES_PER_KB : undefined;
    if (isNumber(found)) return found;
  }
  return null;
}

/** The `details.threshold` of a perf finding with this rule id; a suppressed finding counts, its threshold is a fact of the run. */
function findingThreshold(ctx: PageCtx, ruleId: string, route?: string): number | null {
  for (const f of ctx.report.findings) {
    const details = f.details;
    if (f.source !== 'perf' || (route !== undefined && f.route !== route) || details === undefined || details.ruleId !== ruleId) continue;
    if (isNumber(details.threshold)) return details.threshold;
  }
  return null;
}

/** The first source that exists: the route's spec budget, a budget finding on the route, then the metric's own fallback. */
export function referenceFor(ctx: PageCtx, route: string, metric: MetricKey): Reference | null {
  const budget = specBudget(ctx, route, metric) ?? findingThreshold(ctx, BUDGET_RULE[metric], route);
  if (budget !== null) return { max: budget, source: 'budget' };
  if (metric === 'lcpMs' || metric === 'cls') return { max: CWV_GOOD[metric], source: 'cwv' };
  if (metric === 'requests') return null;
  const configured = ctx.extras.perf !== undefined ? ctx.extras.perf.heavyPageKb * BYTES_PER_KB : findingThreshold(ctx, 'heavy-page');
  return configured === null ? null : { max: configured, source: 'config' };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** The band and the mark of a value on one scale; a scale of 0 draws nothing. */
export function bandGeometry(value: number, max: number): { bandPct: number; markPct: number; over: boolean } {
  const scale = Math.max(value, max) * SCALE_HEADROOM;
  if (scale === 0) return { bandPct: 0, markPct: 0, over: false };
  return { bandPct: round1((max / scale) * PERCENT), markPct: round1((value / scale) * PERCENT), over: value > max };
}

/** `fmtMs`, `fmtBytes`, a CLS of at most 3 decimals without trailing zeros, a whole number of requests. */
export function fmtMetric(metric: MetricKey, value: number): string {
  switch (metric) {
    case 'lcpMs':
      return fmtMs(value);
    case 'transferBytes':
      return fmtBytes(value);
    case 'cls':
      return String(Number(value.toFixed(CLS_DECIMALS)));
    case 'requests':
      return String(Math.round(value));
  }
}

/** `ref 0-2.5 s`, `ref 0-0.1`, `ref 0-3.0 MB`, `ref 0-40`. */
export function refLabel(metric: MetricKey, ref: Reference): string {
  return `ref 0-${fmtMetric(metric, ref.max)}`;
}

const FLAG_MEANING = { H: 'above the reference range', C: 'over a gating budget' } as const;

/**
 * Two cells, value and flag, for a table with one row per page pass. `over` is the flag an out-of-range value gets (`C` for
 * a budget that gates); `note` is markup after the value (the row's own range, when the heading cannot carry it).
 */
export function valueCells(metric: MetricKey, value: number | null, ref: Reference | null, missing: string, over: 'H' | 'C' = 'H', note = ''): string {
  if (value === null) return `<td class="n muted">${e(missing)}${note}</td><td class="f"></td>`;
  const flag = ref !== null && value > ref.max ? flagBox(over, FLAG_MEANING[over]) : '';
  return `<td class="n">${e(fmtMetric(metric, value))}${note}</td><td class="f">${flag}</td>`;
}

/** The band cell (the cell is the track): the range and the mark of `value` on one scale; an empty cell when there is no range or no value. */
export function bandCell(value: number | null, max: number | null): string {
  if (value === null || max === null) return '<td class="b"></td>';
  const g = bandGeometry(value, max);
  return `<td class="b"><i style="width:${g.bandPct}%"></i><b${g.over ? ' class="h"' : ''} style="left:${g.markPct}%"></b></td>`;
}

/** Three cells: the band cell, then `valueCells`. For a table with one row per route. */
export function metricCells(metric: MetricKey, value: number | null, ref: Reference | null, missing: string, over: 'H' | 'C' = 'H', note = ''): string {
  return bandCell(value, ref === null ? null : ref.max) + valueCells(metric, value, ref, missing, over, note);
}

/** The distinct routes of `report.pages`, in report order. */
export function routesOf(ctx: PageCtx): string[] {
  return [...new Set(ctx.report.pages.map((p) => p.route))];
}

/** One metric of one route at one width: the vitals of the page pass, the sizes and counts of its request-log summary; null when there is none. */
export function valueAt(ctx: PageCtx, route: string, viewport: number, metric: MetricKey): number | null {
  if (metric === 'transferBytes' || metric === 'requests') {
    const net = ctx.extras.network?.pages.find((n) => n.route === route && n.viewport === viewport);
    if (net === undefined) return null;
    return metric === 'requests' ? net.requests : net.transferBytes;
  }
  // the page passes of a spec run can repeat a route at a width: the worst of them is what the page shows
  const values = ctx.report.pages
    .filter((p) => p.kind === 'page' && p.route === route && p.viewport === viewport)
    .map((p) => p.metrics[metric])
    .filter(isNumber);
  return values.length === 0 ? null : Math.max(...values);
}

/** The largest `valueAt` over the `kind: 'page'` passes of a route; null when none has a value. */
export function worstOf(ctx: PageCtx, route: string, metric: MetricKey): number | null {
  const widths = new Set(ctx.report.pages.filter((p) => p.kind === 'page' && p.route === route).map((p) => p.viewport));
  const values = [...widths].map((w) => valueAt(ctx, route, w, metric)).filter(isNumber);
  return values.length === 0 ? null : Math.max(...values);
}
