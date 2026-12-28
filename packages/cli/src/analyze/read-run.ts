import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { measuredPasses, redirectedAsExpected, routeSlug, wasRefused, type PageResult, type Report } from '@smokejumper/core';
import { checkNamedPath, checkRunPath, isInside, OUTSIDE_PATH, resolvesOutsideRun, UNUSABLE_NAME } from '../commands/review-paths';
import { buildPageStats, parseRequestLog, passId, type PageStatsOptions } from './stats';
import type { AnalysisStats, PageStats } from './types';

/** The largest request log that is read; a larger file is a page that was not analyzed, not a memory problem. */
export const MAX_LOG_BYTES = 20 * 1024 * 1024;

type NotAnalyzed = AnalysisStats['notAnalyzed'][number];

const REASON = {
  skipped: 'not visited (skipped for the time budget)',
  refused: 'not checked (the site refused the page)',
  redirected: 'not measured (the page redirected, as its spec expects)',
  noLog: 'no request log',
  unsafe: 'unsafe path in report.json',
  outside: 'request log path outside the run directory',
  missing: 'request log not found',
  tooLarge: 'request log larger than 20 MB',
  unreadable: 'request log could not be read',
  notAList: 'request log is not a JSON array',
  shared: 'request log already read for another page',
  linkedOut: 'resolves outside the run folder and is left out of the pack',
} as const;

type Located = { ok: true; file: string } | { ok: false; reason: string; warn: boolean };

const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

/**
 * The real file a page's request log path names, only when the path is relative, stays inside the run directory and so does
 * its real path (a symbolic link out of the run is not followed). Nothing is opened before this says so.
 */
async function locateLog(realRunDir: string, runDir: string, requestLog: string): Promise<Located> {
  const checked = checkRunPath(requestLog);
  if (checked === undefined || 'problem' in checked) {
    const outside = checked !== undefined && checked.problem === OUTSIDE_PATH;
    return { ok: false, reason: outside ? REASON.outside : REASON.unsafe, warn: false };
  }
  let real: string;
  try {
    real = await realpath(resolve(runDir, checked.path));
  } catch (e) {
    return { ok: false, reason: isMissing(e) ? REASON.missing : REASON.unreadable, warn: true };
  }
  return isInside(realRunDir, real) ? { ok: true, file: real } : { ok: false, reason: REASON.outside, warn: false };
}

/** The text of a log file that is a file of at most `MAX_LOG_BYTES`, else the reason it is not read. */
async function readLogText(file: string): Promise<{ text: string } | { reason: string }> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return { reason: REASON.unreadable };
    if (info.size > MAX_LOG_BYTES) return { reason: REASON.tooLarge };
    return { text: await readFile(file, 'utf8') };
  } catch (e) {
    return { reason: isMissing(e) ? REASON.missing : REASON.unreadable };
  }
}

/**
 * `page` with the paths the pack may name. A screenshot that `checkRunPath` refuses is left out, and so is one whose real
 * path lies outside the run (a symbolic link), with a warning, because the pack tells the agent to open the file. A file
 * whose name the tool does not write is left out too, the request log among them (its page is analyzed: the log was read
 * through `locateLog`), and `unusableName` says so.
 */
async function withNamedPaths(realRunDir: string, runDir: string, page: PageResult, warnings: string[]): Promise<{ page: PageResult; unusableName: boolean }> {
  const { screenshot, screenshotFull, requestLog, ...rest } = page;
  let unusableName = false;
  const named = (file: string | undefined, kind: 'screenshot' | 'requestLog'): string | undefined => {
    const checked = checkNamedPath(file, kind);
    if (checked === undefined) return undefined;
    if ('path' in checked) return checked.path;
    if (checked.problem === UNUSABLE_NAME) unusableName = true;
    return undefined;
  };
  const safe = async (file: string | undefined): Promise<string | undefined> => {
    const path = named(file, 'screenshot');
    if (path === undefined || !(await resolvesOutsideRun(realRunDir, runDir, path))) return path;
    warnings.push(`${page.route} at ${page.viewport}: ${path}: ${REASON.linkedOut}`);
    return undefined;
  };
  const kept = { screenshot: await safe(screenshot), screenshotFull: await safe(screenshotFull), requestLog: named(requestLog, 'requestLog') };
  const paths = Object.fromEntries(Object.entries(kept).filter(([, path]) => path !== undefined));
  return { page: { ...rest, ...paths }, unusableName };
}

/** What one read of a run keeps while it goes through the pages of the report. */
interface RunRead {
  dir: string;
  realRunDir: string;
  report: Report;
  /** the real files read so far: a file is opened once */
  openedFiles: Set<string>;
  /** the identities read so far: an identity is read for one page */
  takenIds: Set<string>;
  notAnalyzed: NotAnalyzed[];
  warnings: string[];
  pageStats: PageStatsOptions;
}

/** The key of a page whose log name is left out, in the form of `keyFor` (one for each URL): a key is never the report's own text. */
const namedKey = (page: PageResult): string => `${routeSlug(page.route)}-v${createHash('sha1').update(page.url).digest('hex').slice(0, 6)}@${page.viewport}`;

/** The statistics of one page, or `null` when it is left out (and, where it is not silent, why is in `notAnalyzed` and `warnings`). */
async function readPage(run: RunRead, page: PageResult, id: string | null): Promise<PageStats | null> {
  const where = `${page.route} at ${page.viewport}`;
  const leave = (reason: string, warnAbout?: string): null => {
    run.notAnalyzed.push({ route: page.route, viewport: page.viewport, reason });
    if (warnAbout !== undefined) run.warnings.push(`${where}: ${warnAbout}: ${reason}`);
    return null;
  };
  if (page.skipped !== undefined) return leave(REASON.skipped);
  if (wasRefused(page)) return leave(REASON.refused);
  if (redirectedAsExpected(page)) return leave(REASON.redirected);
  if (page.requestLog === undefined) return leave(REASON.noLog);
  const located = await locateLog(run.realRunDir, run.dir, page.requestLog);
  if (!located.ok) return leave(located.reason, located.warn ? page.requestLog : undefined);
  // an identity that was read for one page is not read again, and neither is a file: this is what bounds the files opened
  if (id !== null && run.takenIds.has(id)) return null;
  if (run.openedFiles.has(located.file)) return leave(REASON.shared);
  if (id !== null) run.takenIds.add(id);
  run.openedFiles.add(located.file);
  const read = await readLogText(located.file);
  if ('reason' in read) return leave(read.reason, page.requestLog);
  let parsed: ReturnType<typeof parseRequestLog> = null;
  try {
    parsed = parseRequestLog(JSON.parse(read.text));
  } catch {
    // not JSON: the same reason as a JSON value that is no list
  }
  if (parsed === null) return leave(REASON.notAList, page.requestLog);
  if (parsed.dropped > 0) run.warnings.push(`${where}: ${parsed.dropped} entries of ${page.requestLog} were not read`);
  const named = await withNamedPaths(run.realRunDir, run.dir, page, run.warnings);
  const stats = buildPageStats(named.page, parsed.entries, run.report.findings, run.pageStats);
  if (!named.unusableName) return stats;
  return { ...stats, unusableName: true, ...(stats.requestLog === '' ? { key: namedKey(page) } : {}) };
}

/** The request log of the journeys of one route at one width (a flow pass). */
export interface JourneyLog {
  route: string;
  viewport: number;
  requestLog: string;
}

/** Why a journey's log is not one the pack may name, or `null` when it is a file of the run named as the tool names it. */
async function unnameable(realRunDir: string, runDir: string, requestLog: string): Promise<string | null> {
  const checked = checkNamedPath(requestLog, 'requestLog');
  // a name of another shape is left out like that of a page's log: its problem says what is wrong with it
  if (checked === undefined || 'problem' in checked) return checked?.problem ?? REASON.noLog;
  const located = await locateLog(realRunDir, runDir, checked.path);
  if (!located.ok) return located.reason;
  const isFile = await stat(located.file).then(
    (info) => info.isFile(),
    () => false,
  );
  return isFile ? null : REASON.unreadable;
}

/**
 * The request logs of the run's journeys, for the pack of `analyze` to name and an answer to cite. They are not read and
 * not part of the statistics, which are of the page passes. A path is checked like a page's (D270): the pack tells an
 * agent to open the file.
 */
export async function readJourneyLogs(dir: string, report: Report): Promise<{ logs: JourneyLog[]; warnings: string[] }> {
  const realRunDir = await realpath(dir).catch(() => resolve(dir));
  const logs: JourneyLog[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const { kind, route, viewport, requestLog } of report.pages) {
    if (kind !== 'flows' || requestLog === undefined || seen.has(requestLog)) continue;
    seen.add(requestLog);
    const reason = await unnameable(realRunDir, dir, requestLog);
    if (reason === null) logs.push({ route, viewport, requestLog });
    else warnings.push(`${route} at ${viewport}: ${requestLog}: ${reason}`);
  }
  return { logs, warnings };
}

/**
 * The statistics of every page pass of a run that has a request log, read from the run directory as input: a path that
 * is unsafe, absolute or leaves the run directory (a symbolic link included) is never opened, a file over `MAX_LOG_BYTES`
 * is not read, and a log that is missing, a folder or not a list leaves one page out, never the run. Flow passes are not listed.
 * `report` should be redacted: its URLs end up in the statistics.
 *
 * A log file is opened once: a second page that names a file already read is left out (a run never has two pages with one log,
 * so a report that does is not one to read the same file for again and again). With `only` (page identities, `passId`), a
 * page of any other identity is not looked at and not listed, and each identity is read for one page at most, so the number of
 * files opened is bounded by `only` and not by what the report lists (D337: the report may be an artifact of unknown size).
 */
export async function readRunPages(
  dir: string,
  report: Report,
  options: { only?: ReadonlySet<string> } & PageStatsOptions = {},
): Promise<{ pages: PageStats[]; notAnalyzed: AnalysisStats['notAnalyzed']; warnings: string[] }> {
  const pages: PageStats[] = [];
  const run: RunRead = {
    dir,
    realRunDir: await realpath(dir).catch(() => resolve(dir)),
    report,
    openedFiles: new Set<string>(),
    takenIds: new Set<string>(),
    notAnalyzed: [],
    warnings: [],
    pageStats: { problemCalls: options.problemCalls },
  };
  for (const page of measuredPasses(report.pages)) {
    if (page.kind !== 'page') continue;
    const id = options.only === undefined ? null : passId(page);
    if (id !== null && !options.only?.has(id)) continue;
    const stats = await readPage(run, page, id);
    if (stats !== null) pages.push(stats);
  }
  return { pages, notAnalyzed: run.notAnalyzed, warnings: run.warnings };
}
