// The number a flag stands on, read from the statistics the flag was made from: `pack.md` joins the flags of one page at
// several widths into one line, which then says the worst value and the range instead of one width's sentence.
import type { AnalysisStats, Flag, PagePattern } from './types';

export interface Measured {
  value: number;
  /** the larger is the worse */
  badness: number;
  unit: string;
}

const BYTES_PER_KB = 1024;

const measured = (value: number, unit: string, badness = value): Measured => ({ value, unit, badness });

/** A range as a flag line says it: `3000 to 7000 ms`. */
export function rangeWords(all: readonly Measured[]): string {
  const values = all.map((m) => m.value);
  const unit = all[0]?.unit ?? '';
  const say = (n: number): string => (unit.startsWith('KB') ? n.toFixed(1) : `${n}`);
  return `${say(Math.min(...values))} to ${say(Math.max(...values))} ${unit}`;
}

function ofPattern(pattern: PagePattern): Measured {
  switch (pattern.kind) {
    case 'redirect':
      return measured(pattern.hops, 'redirects');
    case 'repeated-data':
      return measured(pattern.times, 'times');
    case 'slow-body':
    case 'slow-server':
      return measured(pattern.ms, 'ms');
    case 'uncached-files':
      return measured(pattern.files, 'files');
    case 'failed-images':
      return measured(pattern.count, 'images');
  }
}

/** How an outlier's metric is counted; `low` outliers are flagged too, so the worst is the farthest from the median. */
const OUTLIER_UNITS = { transfer: 'KB', requests: 'requests', lcp: 'ms', latency: 'ms' } as const;

function ofOutlier(flag: Flag, stats: AnalysisStats): Measured | null {
  const outlier = stats.outliers.find((o) => flag.kind === `outlier-${o.metric}` && o.page === flag.page && o.endpoint === flag.endpoint);
  if (outlier === undefined) return null;
  const per = outlier.metric === 'transfer' ? BYTES_PER_KB : 1;
  return measured(outlier.value / per, OUTLIER_UNITS[outlier.metric], Math.abs(outlier.value - outlier.median));
}

function ofRegression(flag: Flag, stats: AnalysisStats): Measured | null {
  const delta = stats.compare?.pages.find((p) => p.page === flag.page);
  if (flag.kind === 'regression-lcp') return delta?.lcpMs == null ? null : measured(delta.lcpMs.delta, 'ms more');
  return delta?.transferBytes == null ? null : measured(delta.transferBytes.delta / BYTES_PER_KB, 'KB more');
}

/** The number of a flag, or `null` for a kind that has none (a new or gone call, a changed status mix). */
export function measuredFlag(flag: Flag, stats: AnalysisStats): Measured | null {
  if (flag.kind.startsWith('outlier-')) return ofOutlier(flag, stats);
  if (flag.kind === 'regression-lcp' || flag.kind === 'regression-transfer') return ofRegression(flag, stats);
  const patterns = stats.pages.find((p) => p.key === flag.page)?.patterns ?? [];
  const pattern = patterns.find((p) => p.kind === flag.kind && (!('endpoint' in p) || p.endpoint === flag.endpoint));
  return pattern === undefined ? null : ofPattern(pattern);
}
