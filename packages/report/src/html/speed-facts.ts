/**
 * What the run measured about speed, read the same way on the Overview and on the Performance tab, so the two never contradict
 * each other: a run with no page load time (a 0.2 report, or a load that could not be read) is "not measured", never "nothing slow".
 */
import type { Report } from '@smokejumper/core';
import type { PageCtx } from './context';

/**
 * The slowest page load of the run, in ms, or null. Only `metrics.loadMs` counts (`PerfSession.metrics` in `packages/checks/src/perf.ts`);
 * a run without `perf`, or a page whose load time could not be read, has none. The page duration and the LCP are not a load time.
 */
export function slowestLoad(report: Report): number | null {
  const loads = report.pages
    .filter((p) => p.kind === 'page' && p.skipped === undefined)
    .map((p) => p.metrics.loadMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return loads.length === 0 ? null : Math.max(...loads);
}

/** The slowest request the network summary names, in ms, or null. */
export function slowestRequest(ctx: PageCtx): number | null {
  const times = (ctx.extras.network?.pages ?? []).flatMap((p) => p.slowest.map((c) => c.ms)).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return times.length === 0 ? null : Math.max(...times);
}
