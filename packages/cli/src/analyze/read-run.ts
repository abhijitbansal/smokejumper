import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PageResult, Report } from '@smokejumper/core';
import { checkRunPath, isInside, OUTSIDE_PATH, resolvesOutsideRun } from '../commands/review-paths';
import { buildPageStats, parseRequestLog, passId } from './stats';
import type { AnalysisStats, PageStats } from './types';

/** The largest request log that is read; a larger file is a page that was not analyzed, not a memory problem. */
export const MAX_LOG_BYTES = 20 * 1024 * 1024;

type NotAnalyzed = AnalysisStats['notAnalyzed'][number];

const REASON = {
  skipped: 'not visited (skipped for the time budget)',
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
 * `page` with the screenshot paths the pack may name: one that `checkRunPath` refuses is left out, and so is one whose real
 * path lies outside the run (a symbolic link), with a warning, because the pack tells the agent to open the file.
 */
async function withSafeScreenshots(realRunDir: string, runDir: string, page: PageResult, warnings: string[]): Promise<PageResult> {
  const { screenshot, screenshotFull, ...rest } = page;
  const safe = async (file: string | undefined): Promise<string | undefined> => {
    const checked = checkRunPath(file);
    if (checked === undefined || !('path' in checked)) return undefined;
    if (await resolvesOutsideRun(realRunDir, runDir, checked.path)) {
      warnings.push(`${page.route} at ${page.viewport}: ${checked.path}: ${REASON.linkedOut}`);
      return undefined;
    }
    return checked.path;
  };
  const kept = { screenshot: await safe(screenshot), screenshotFull: await safe(screenshotFull) };
  return { ...rest, ...(kept.screenshot === undefined ? {} : { screenshot: kept.screenshot }), ...(kept.screenshotFull === undefined ? {} : { screenshotFull: kept.screenshotFull }) };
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
  options: { only?: ReadonlySet<string> } = {},
): Promise<{ pages: PageStats[]; notAnalyzed: AnalysisStats['notAnalyzed']; warnings: string[] }> {
  const pages: PageStats[] = [];
  const notAnalyzed: NotAnalyzed[] = [];
  const warnings: string[] = [];
  const realRunDir = await realpath(dir).catch(() => resolve(dir));
  const openedFiles = new Set<string>();
  const takenIds = new Set<string>();
  for (const page of report.pages) {
    if (page.kind !== 'page') continue;
    const id = options.only === undefined ? null : passId(page);
    if (id !== null && !options.only?.has(id)) continue;
    const where = `${page.route} at ${page.viewport}`;
    const leave = (reason: string, warnAbout?: string): void => {
      notAnalyzed.push({ route: page.route, viewport: page.viewport, reason });
      if (warnAbout !== undefined) warnings.push(`${where}: ${warnAbout}: ${reason}`);
    };
    if (page.skipped !== undefined) {
      leave(REASON.skipped);
      continue;
    }
    if (page.requestLog === undefined) {
      leave(REASON.noLog);
      continue;
    }
    const located = await locateLog(realRunDir, dir, page.requestLog);
    if (!located.ok) {
      leave(located.reason, located.warn ? page.requestLog : undefined);
      continue;
    }
    // an identity that was read for one page is not read again, and neither is a file: this is what bounds the files opened
    if (id !== null && takenIds.has(id)) continue;
    if (openedFiles.has(located.file)) {
      leave(REASON.shared);
      continue;
    }
    if (id !== null) takenIds.add(id);
    openedFiles.add(located.file);
    const read = await readLogText(located.file);
    if ('reason' in read) {
      leave(read.reason, page.requestLog);
      continue;
    }
    let parsed: ReturnType<typeof parseRequestLog> = null;
    try {
      parsed = parseRequestLog(JSON.parse(read.text));
    } catch {
      // not JSON: the same reason as a JSON value that is no list
    }
    if (parsed === null) {
      leave(REASON.notAList, page.requestLog);
      continue;
    }
    if (parsed.dropped > 0) warnings.push(`${where}: ${parsed.dropped} entries of ${page.requestLog} were not read`);
    pages.push(buildPageStats(await withSafeScreenshots(realRunDir, dir, page, warnings), parsed.entries, report.findings));
  }
  return { pages, notAnalyzed, warnings };
}
