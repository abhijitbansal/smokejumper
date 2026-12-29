import { join } from 'node:path';
import { pageId } from './compare';
import { shellQuote } from '../commands/review-pack';
import { readRunFile } from '../commands/run-files';
import type { Finding } from '@smokejumper/core';
import type { JourneyLog } from './read-run';
import { saidByChecks, type CheckSaid } from './said-by-checks';
import type { AnalysisStats, Flag, PageStats } from './types';

export { MAX_PACK_CHARACTERS, renderAnalysisPackMarkdown } from './pack-markdown';

/** The most routes the pack holds; the rest are counted and left to `stats.json`, which has every route (D269 part 5). */
export const MAX_PACK_ROUTES = 25;
/** The longest purpose the pack holds, in characters; a longer one is cut and ends with an ellipsis, like a code-check message of `review`. */
export const MAX_PURPOSE_CHARACTERS = 300;

export interface AnalysisPackRoute {
  route: string;
  url: string;
  purpose?: string;
  /** flag ids on this route */
  flags: string[];
  pages: Array<{
    key: string;
    viewport: number;
    requests: number;
    transferBytes: number | null;
    lcpMs: number | null;
    requestLog?: string;
    screenshot?: string;
    screenshotFull?: string;
    unusableName?: true;
    /** absolute: the request log of the same page in the compare run, to read beside this one; never a cite */
    compareRequestLog?: string;
  }>;
  /** the request logs of the route's journeys (its flow passes): not part of the numbers, and citable */
  journeys?: Array<{ viewport: number; requestLog: string }>;
}

/** The compare run's folder and pages (`ScanCompare`), for what the pack says of the same page then (D441). */
export interface ComparedRun {
  dir: string;
  pages: readonly PageStats[];
}

/** A flag of the pack; beside an LCP flag, the document's time to first byte. `before` is absent with no compare run. */
export type PackFlag = Flag & { documentTtfbMs?: { now: number | null; before?: number | null } };

export interface AnalysisPack {
  schemaVersion: 1;
  /** absolute */
  runDir: string;
  run: AnalysisStats['run'];
  /** the compare run as a reference, else its run id; null when the run was not compared */
  compare: string | null;
  /** absolute: the folder of the compare run, whose request logs `pack.md` names by the pattern; absent with no compare run */
  compareDir?: string;
  /** absolute */
  statsPath: string;
  flags: PackFlag[];
  /** what the code checks said about the same things (D655); absent when they said nothing */
  said?: CheckSaid[];
  routes: AnalysisPackRoute[];
  omittedRoutes: number;
  /** what an answer's `route` and `viewport` may name */
  runRoutes: string[];
  runWidths: number[];
  /** what an answer's `cites` may hold: every flag id, `analysis/stats.json`, the request log and screenshots of every analyzed page, and the request log of every journey */
  citable: string[];
  /** absolute */
  answerPath: string;
  ingestCommand: string;
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byNumber = (a: number, b: number): number => a - b;

/** A purpose, cut at `MAX_PURPOSE_CHARACTERS` whole characters (an emoji is never split) with `…`. */
function capPurpose(purpose: string): string {
  const characters = [...purpose];
  return characters.length <= MAX_PURPOSE_CHARACTERS ? purpose : `${characters.slice(0, MAX_PURPOSE_CHARACTERS).join('')}…`;
}

/** The pages of the compare run by identity (route, path and width), the first of each. */
function earlierPages(compared: ComparedRun | undefined): Map<string, PageStats> {
  const earlier = new Map<string, PageStats>();
  for (const page of compared?.pages ?? []) if (!earlier.has(pageId(page))) earlier.set(pageId(page), page);
  return earlier;
}

const LCP_FLAGS: readonly Flag['kind'][] = ['outlier-lcp', 'regression-lcp'];

function packFlag(flag: Flag, stats: AnalysisStats, earlier: ReadonlyMap<string, PageStats>): PackFlag {
  if (!LCP_FLAGS.includes(flag.kind)) return flag;
  const page = stats.pages.find((p) => p.key === flag.page);
  const now = page?.vitals.ttfbMs ?? null;
  if (stats.compare === null) return { ...flag, documentTtfbMs: { now } };
  const before = page === undefined ? null : (earlier.get(pageId(page))?.vitals.ttfbMs ?? null);
  return { ...flag, documentTtfbMs: { now, before } };
}

/** The journeys' logs of one route, narrowest width first; absent when it has none. */
function journeysOf(route: string, journeys: readonly JourneyLog[]): Pick<AnalysisPackRoute, 'journeys'> {
  const own = journeys.filter((j) => j.route === route).sort((a, b) => byNumber(a.viewport, b.viewport) || byText(a.requestLog, b.requestLog));
  return own.length === 0 ? {} : { journeys: own.map(({ viewport, requestLog }) => ({ viewport, requestLog })) };
}

function packRoute(route: string, pages: readonly PageStats[], flags: readonly Flag[], purposes: ReadonlyMap<string, string>, compared: ComparedRun | undefined): AnalysisPackRoute {
  const earlier = earlierPages(compared);
  const compareLog = (page: PageStats): { compareRequestLog?: string } => {
    const log = earlier.get(pageId(page))?.requestLog;
    return compared === undefined || log === undefined || log === '' ? {} : { compareRequestLog: join(compared.dir, log) };
  };
  const byWidth = [...pages].sort((a, b) => byNumber(a.viewport, b.viewport));
  const widest = byWidth[byWidth.length - 1] as PageStats;
  const purpose = purposes.get(route);
  return {
    route,
    url: widest.url,
    ...(purpose === undefined ? {} : { purpose: capPurpose(purpose) }),
    flags: flags.filter((f) => f.route === route).map((f) => f.id),
    pages: byWidth.map((p) => ({
      key: p.key,
      viewport: p.viewport,
      requests: p.requests,
      transferBytes: p.transferBytes,
      lcpMs: p.vitals.lcpMs,
      ...(p.requestLog === '' ? {} : { requestLog: p.requestLog }),
      ...(p.screenshot === undefined ? {} : { screenshot: p.screenshot }),
      ...(p.screenshotFull === undefined ? {} : { screenshotFull: p.screenshotFull }),
      ...(p.unusableName === undefined ? {} : { unusableName: p.unusableName }),
      ...compareLog(p),
    })),
  };
}

/** The files an answer may cite, in the order of the pack: the flag ids, the stats file, then each page's files in stats order; no file twice. */
function citableOf(stats: AnalysisStats, journeys: readonly JourneyLog[]): string[] {
  const files = stats.pages.flatMap((p) => [...(p.requestLog === '' ? [] : [p.requestLog]), ...(p.screenshot === undefined ? [] : [p.screenshot]), ...(p.screenshotFull === undefined ? [] : [p.screenshotFull])]);
  return [...new Set([...stats.flags.map((f) => f.id), 'analysis/stats.json', ...files, ...journeys.map((j) => j.requestLog)])];
}

/**
 * The statistics of a run as the pack for an agent's model holds them: one entry per route (flagged routes first, the first
 * `MAX_PACK_ROUTES` kept), and what an answer may name and cite. It holds no more than `stats.json` does and leaves the full
 * lists to it. Pure: the purposes of the routes come from the caller, which read them from the specs, and `compared` is the
 * compare run as the caller read it.
 */
export function buildAnalysisPack(stats: AnalysisStats, runDir: string, purposes: ReadonlyMap<string, string>, compared?: ComparedRun, journeys: readonly JourneyLog[] = [], started = 'smokejumper', findings: readonly Finding[] = []): AnalysisPack {
  const said = saidByChecks(findings);
  const byRoute = new Map<string, PageStats[]>();
  for (const page of stats.pages) byRoute.set(page.route, [...(byRoute.get(page.route) ?? []), page]);
  const flagCount = (route: string): number => stats.flags.filter((f) => f.route === route).length;
  const ordered = [...byRoute.keys()].sort((a, b) => flagCount(b) - flagCount(a) || byText(a, b));
  const answerPath = join(runDir, 'analysis', 'answer.json');
  return {
    schemaVersion: 1,
    runDir,
    run: stats.run,
    compare: stats.compare === null ? null : (stats.compare.run.ref ?? stats.compare.run.id),
    ...(compared === undefined ? {} : { compareDir: compared.dir }),
    statsPath: join(runDir, 'analysis', 'stats.json'),
    flags: stats.flags.map((flag) => packFlag(flag, stats, earlierPages(compared))),
    ...(said.length === 0 ? {} : { said }),
    routes: ordered.slice(0, MAX_PACK_ROUTES).map((route) => ({ ...packRoute(route, byRoute.get(route) as PageStats[], stats.flags, purposes, compared), ...journeysOf(route, journeys) })),
    omittedRoutes: Math.max(0, ordered.length - MAX_PACK_ROUTES),
    runRoutes: [...byRoute.keys()].sort(byText),
    runWidths: [...new Set(stats.pages.map((p) => p.viewport))].sort(byNumber),
    citable: citableOf(stats, journeys),
    answerPath,
    ingestCommand: `${started} analyze ${shellQuote(runDir)} --ingest ${shellQuote(answerPath)}`,
  };
}

export type PackRead = { ok: true; citable: string[]; compare: string | null } | { ok: false; reason: 'missing' | 'invalid' };

/**
 * The cite list and the compare run of `<run>/analysis/pack.json`, which the ingest checks an answer against (never the
 * statistics, which may have changed since the pack). A file that exists and cannot be read throws, so the cause is not mistaken for a missing pack.
 */
export async function readAnalysisPack(runDir: string): Promise<PackRead> {
  let text: string;
  try {
    text = await readRunFile(runDir, join('analysis', 'pack.json'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, reason: 'missing' };
    throw e;
  }
  let pack: unknown;
  try {
    pack = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (typeof pack !== 'object' || pack === null || Array.isArray(pack)) return { ok: false, reason: 'invalid' };
  const { citable, compare } = pack as { citable?: unknown; compare?: unknown };
  if (!Array.isArray(citable) || !citable.every((cite) => typeof cite === 'string')) return { ok: false, reason: 'invalid' };
  return { ok: true, citable: citable as string[], compare: typeof compare === 'string' ? compare : null };
}
