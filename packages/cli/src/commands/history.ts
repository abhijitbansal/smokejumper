import type { Command } from 'commander';
import { redactDeep } from '@smokejumper/core';
import { HISTORY_MAX as PAGE_HISTORY_MAX } from '@smokejumper/report';
import { pageId } from '../analyze/compare';
import { readRunPages } from '../analyze/read-run';
import { historyOf } from '../compare/history';
import { scanFor } from '../compare/extras';
import { idOf } from '../compare/pages';
import { recordOf, type PageRec, type RunRec } from '../compare/record';
import { SCAN_BYTES, SCAN_FOLDERS, SCAN_MATCHES, type EarlierRun, type ScanLimits } from '../compare/scan';
import { historyLines, nearestRoutes, routeLines, type RoutePoint } from '../compare/text';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { jsonText, plainLine } from '../text';
import { placeOf } from './report-previous';
import { readReport, usageError } from './run-files';
import { resolveRunArg } from './run-ref';
import { guarded, type GlobalOptions } from './shared';

export interface HistoryOptions extends GlobalOptions {
  route?: string;
  limit?: string;
  json?: boolean;
}

/** The default and the most runs `history` lists (design, section 4); the page's strip holds `HISTORY_MAX` of them. */
export const DEFAULT_LIMIT = PAGE_HISTORY_MAX;
export const MAX_LIMIT = 200;

/** The note when the list was cut short; it says to raise `--limit` only while that can still help. */
export const leftOutNote = (limit: number): string =>
  limit < MAX_LIMIT ? `note: older runs are left out; raise --limit (at most ${MAX_LIMIT})\n` : `note: older runs are left out; ${MAX_LIMIT} is the most that history lists\n`;

function parseLimit(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= MAX_LIMIT ? n : null;
}

/**
 * The bounds of the scan for a list of `limit` runs: the page's (60 folders, 20 runs, 60 MB) scaled up, so that a longer list
 * opens up to 3 folders for each run it lists and reads up to 60 MB for each 20 of them. One report is in memory at a time.
 */
export function limitsFor(limit: number): ScanLimits {
  return { folders: Math.max(SCAN_FOLDERS, limit * 3), matches: limit - 1, bytes: SCAN_BYTES * Math.max(1, Math.ceil(limit / SCAN_MATCHES)) };
}

/** A page pass that was measured: one skipped, refused by the site (D451) or redirected as expected (D571) has no measure to list. */
const checked = (p: PageRec): boolean => p.kind === 'page' && !p.skipped && !p.refused && !p.redirected && !p.beside;
const isOf = (route: string, p: PageRec): boolean => p.route === route || p.path === route;
const plain = (route: string, rec: RunRec): boolean => rec.pages.some((p) => checked(p) && isOf(route, p));

/** Why a route has no row in any of the runs of `chain`, and the nearest routes that do when none asked for it. */
function noRows(route: string, chain: readonly RunRec[]): string {
  const refused = chain.filter((rec) => rec.pages.some((p) => p.refused && isOf(route, p))).length;
  if (refused > 0) return `route "${plainLine(route)}" was checked in none of the ${chain.length} runs: the site refused it in ${refused} of them`;
  const redirected = chain.filter((rec) => rec.pages.some((p) => p.redirected && isOf(route, p))).length;
  if (redirected > 0) return `route "${plainLine(route)}" was measured in none of the ${chain.length} runs: it redirected, as its spec expects, in ${redirected} of them`;
  const nearest = nearestRoutes(route, chain.flatMap((rec) => rec.pages.filter(checked).map((p) => p.route)));
  return `route "${plainLine(route)}" is in none of the ${chain.length} runs.${nearest.length > 0 ? ` Nearest: ${nearest.map(plainLine).join(', ')}` : ''}`;
}

/** The pages of `route` in one run, with their LCP, CLS and INP from the digest and the transfer from the request logs of those pages only. */
async function routePoints(rec: RunRec, dir: string, route: string): Promise<RoutePoint[]> {
  const pages = rec.pages.filter((p) => checked(p) && isOf(route, p));
  const transfer = new Map<string, number>();
  try {
    const read = await readReport(dir);
    if (!('error' in read)) {
      const only = new Set(pages.map(idOf));
      for (const stats of (await readRunPages(dir, redactDeep(read.report), { only })).pages) {
        if (stats.transferBytes !== null) transfer.set(pageId(stats), stats.transferBytes);
      }
    }
  } catch {
    // a run whose logs cannot be read still shows its other values
  }
  return pages.map((p) => ({ ref: rec.ref, startedAt: rec.startedAt, viewport: p.viewport, lcpMs: p.lcpMs, cls: p.cls, inpMs: p.inpMs, transferBytes: transfer.get(idOf(p)) ?? null }));
}

/**
 * `smokejumper history [--route <route>] [--limit <n>] [--json]`: the runs of the group, else of the site, of the latest run over
 * time (default 20, at most 200), oldest first; with `--route`, LCP, CLS, INP and the transfer of that route per screen size, the
 * transfer read from the request logs of that route only. Same scan and the same rule for "the runs of the group or site" as the
 * report. A route that no run has is an error that lists the nearest ones. Never gates; exit 0, or 2 for a bad flag or no runs.
 */
export async function runHistory(options: HistoryOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    let limit = DEFAULT_LIMIT;
    if (options.limit !== undefined) {
      const parsed = parseLimit(options.limit);
      if (parsed === null) return usageError(io, `--limit must be a whole number from 1 to ${MAX_LIMIT} (got "${plainLine(options.limit)}")`);
      limit = parsed;
    }
    const found = await resolveRunArg(io, options, undefined, 'report.json');
    if (!found.ok) return usageError(io, found.message);
    const read = await readReport(found.dir);
    if ('error' in read) return usageError(io, read.error);
    const now = { ...recordOf(read.report), ref: found.ref ?? recordOf(read.report).ref };
    const scan = await scanFor(placeOf(found), read.report, limitsFor(limit));
    const { points, cut, chain } = historyOf(now, scan.runs.map((r) => r.rec), limit);
    setOutcome(io, 'history', { runs: points.length, route: options.route !== undefined });
    const stoppedShort = cut || scan.cut;
    const dirOf = (rec: RunRec): string => (rec === now ? found.dir : (scan.runs.find((r: EarlierRun) => r.rec === rec)?.dir ?? found.dir));

    if (options.route === undefined) {
      if (options.json) io.out(`${jsonText({ now: now.ref, how: scan.how ?? null, runs: points, cut: stoppedShort })}\n`);
      else io.out(`${historyLines(points).join('\n')}\n`);
    } else {
      const route = options.route;
      const runs = chain.filter((rec) => plain(route, rec));
      if (runs.length === 0) return usageError(io, noRows(route, chain));
      const rows: RoutePoint[] = [];
      for (const rec of runs) rows.push(...(await routePoints(rec, dirOf(rec), route)));
      if (options.json) io.out(`${jsonText({ now: now.ref, how: scan.how ?? null, route, points: rows, cut: stoppedShort })}\n`);
      else io.out(`${routeLines(route, rows).join('\n')}\n`);
    }
    if (stoppedShort && options.json !== true) io.err(leftOutNote(limit));
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('history')
    .description('list the runs of the latest run\'s group (or site) over time, or one route with LCP, CLS, INP and transfer per screen size')
    .option('--route <route>', 'show LCP, CLS, INP and the transfer of this route for each screen size, run by run')
    .option('--limit <n>', `list at most this many runs, the latest included (default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT})`)
    .option('--json', 'print the result as JSON on stdout')
    .action(async (_opts: HistoryOptions, cmd: Command) => {
      setCode(await runHistory(cmd.optsWithGlobals<HistoryOptions>(), io));
    });
}
