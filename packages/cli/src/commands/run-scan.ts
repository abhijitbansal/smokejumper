/**
 * The anomaly scan of the code (D406): no browser, no network, no model. A finished `run`, `crawl` or `baseline` makes it from the
 * request logs it wrote and the earlier run of the one bounded scan; `analyze` shares the pick of that run and the shape that is
 * stored in `report.json` (`analysisStats`), so both say the same.
 */
import { capText, redactDeep, type AnalysisItem, type Report } from '@smokejumper/core';
import { pageId } from '../analyze/compare';
import { buildStats } from '../analyze/flags';
import { readRunPages } from '../analyze/read-run';
import { passId } from '../analyze/stats';
import { ANALYZE, type AnalysisStats, type CompareHow, type CompareResult, type Flag, type PageStats } from '../analyze/types';
import type { ScanResult } from '../compare/scan';
import { firstLine, plainLine } from '../text';
import type { RunReads } from './report-extras';
import type { RunPlace } from './report-previous';
import { readReport, writeRunFiles } from './run-files';

/** How many flagged items `report.json` holds; `flags` stays the whole count, and `analysis/stats.json` has every one. */
export const SCAN_ITEMS_MAX = 100;
const ENDPOINT_MAX = 300;
const MESSAGE_MAX = 500;
/** How many warnings about this run's logs reach the terminal. */
const LOG_WARNINGS_MAX = 10;

const NAME_ONE_HINT = '; name one with --compare';
const NO_EARLIER_NOTE = `no earlier run to compare with${NAME_ONE_HINT}`;
const NO_SCAN_NOTE = 'the earlier runs could not be read';

export interface ScanCompare {
  run: CompareResult['run'];
  how: CompareHow;
  pages: PageStats[];
}

export const comparedRunOf = (report: Report, ref: string | null): CompareResult['run'] => ({
  id: report.run.id,
  ref,
  command: report.run.command ?? report.run.mode,
  baseURL: report.run.baseURL,
  startedAt: report.run.startedAt,
});

/** The pages of a compare run: its warnings carry the prefix `compare run: `. With `only`, no other page is opened. */
export async function comparedPagesOf(dir: string, report: Report, warn: (text: string) => void, only?: ReadonlySet<string>): Promise<PageStats[]> {
  const read = await readRunPages(dir, report, only === undefined ? {} : { only });
  for (const text of read.warnings) warn(`compare run: ${text}`);
  return read.pages;
}

/** The run `analyze` compares with when none is named: the first one of the scan, or why there is none. */
export async function defaultCompare(
  scan: ScanResult,
  warn: (text: string) => void,
  only?: ReadonlySet<string>,
): Promise<{ input: (ScanCompare & { report: Report }) | null; note: string }> {
  const [picked] = scan.runs;
  if (picked === undefined || scan.how === null) return { input: null, note: NO_EARLIER_NOTE };
  const ref = picked.rec.ref;
  const read = await readReport(picked.dir);
  if ('error' in read) {
    warn(`compare run ${ref}: ${read.error}`);
    return { input: null, note: `the earlier run ${ref} could not be read` };
  }
  const report = redactDeep(read.report);
  const pages = await comparedPagesOf(picked.dir, report, warn, only);
  return { input: { run: comparedRunOf(report, ref), how: scan.how, pages, report }, note: '' };
}

function itemOf({ id, kind, route, viewport, endpoint, message }: Flag): AnalysisItem {
  return { id, kind, route, viewport, ...(endpoint === undefined ? {} : { endpoint: capText(endpoint, ENDPOINT_MAX) }), message: capText(message, MESSAGE_MAX) };
}

/** `analysisStats` of `report.json`, from the statistics. Redacted like `stats.json`. */
export function analysisStatsOf(stats: AnalysisStats, computedAt: string): NonNullable<Report['analysisStats']> {
  const comparedWith = stats.compare?.run.ref ?? stats.compare?.run.id;
  return redactDeep({
    computedAt,
    passes: stats.pages.length,
    flags: stats.flags.length,
    items: stats.flags.slice(0, SCAN_ITEMS_MAX).map(itemOf),
    ...(comparedWith === undefined ? {} : { comparedWith }),
    // the page says why, not which flag of `analyze` would change it
    ...(stats.compare === null && stats.compareNote !== undefined ? { compareNote: stats.compareNote.replace(NAME_ONE_HINT, '') } : {}),
  });
}

/** The pages of the earlier report that have a log and that this run lacks, as `<path>@<width>`: named without opening their logs. */
function pagesOnlyIn(earlier: Report, current: ReadonlySet<string>): string[] {
  return earlier.pages
    .filter((page) => page.kind === 'page' && page.skipped === undefined && page.requestLog !== undefined && !current.has(passId(page)))
    .map((page) => `${passId(page).split('\n')[1]}@${page.viewport}`);
}

export interface ScanInput {
  runDir: string;
  place: RunPlace;
  ref: string;
  reads: RunReads;
  warn: (text: string) => void;
}

/**
 * The statistics of a finished run. Unlike `analyze`, it opens in the earlier run only the logs of pages this run has, so the
 * work of an automatic step is bounded by this run (D337 (5a)).
 */
async function statsOfRun(report: Report, input: ScanInput, pages: PageStats[], notAnalyzed: AnalysisStats['notAnalyzed']): Promise<AnalysisStats> {
  const current = new Set(pages.map(pageId));
  const { scan } = input.reads;
  const compared = scan === null ? { input: null, note: NO_SCAN_NOTE } : await defaultCompare(scan, () => undefined, current);
  const stats = buildStats({
    report,
    name: input.place.name,
    ref: input.ref,
    pages,
    notAnalyzed,
    compare: compared.input,
    ...(compared.input === null ? { compareNote: compared.note } : {}),
  });
  if (compared.input === null || stats.compare === null) return stats;
  return { ...stats, compare: { ...stats.compare, onlyInCompare: pagesOnlyIn(compared.input.report, current) } };
}

/** A page as `stats.json` keeps it: the shared read lists more failed and cancelled calls, for the report page. The counts stay whole. */
const withTopCalls = (page: PageStats): PageStats => ({ ...page, failed: page.failed.slice(0, ANALYZE.topCalls), cancelled: page.cancelled.slice(0, ANALYZE.topCalls) });

const reasonOf = (e: unknown): string => plainLine(firstLine(e instanceof Error ? e.message : String(e)));

/** `analysis/stats.json`, written as `analyze --print` writes it (D270: never through a link); a failure is a warning. */
async function writeStats(runDir: string, stats: AnalysisStats, warn: (text: string) => void): Promise<void> {
  try {
    const written = await writeRunFiles(runDir, 'analysis', [['stats.json', `${JSON.stringify(redactDeep(stats), null, 2)}\n`]]);
    if (!written.ok) warn(written.message);
  } catch (e) {
    warn(`analysis/stats.json was not written: ${reasonOf(e)}`);
  }
}

/** What the read of this run's own logs could not use, once each. The text quotes the run folder, so it is one plain line. */
function warnAboutLogs(warnings: readonly string[], warn: (text: string) => void): void {
  const lines = [...new Set(warnings.map((text) => capText(plainLine(text), MESSAGE_MAX)))];
  for (const line of lines.slice(0, LOG_WARNINGS_MAX)) warn(line);
  if (lines.length > LOG_WARNINGS_MAX) warn(`${lines.length - LOG_WARNINGS_MAX} more warnings about the request logs of this run are not shown`);
}

/**
 * `report` with `analysisStats`, and `analysis/stats.json` in the run folder. It never throws and never changes anything else: a
 * run with no page pass that has a request log, or a scan that fails, gives `report` back as it is.
 */
export async function scanRun(report: Report, input: ScanInput): Promise<Report> {
  try {
    const { read } = input.reads;
    if (read !== null) warnAboutLogs(read.warnings, input.warn);
    if (read === null || read.pages.length === 0) return report;
    const stats = await statsOfRun(report, input, read.pages.map(withTopCalls), read.notAnalyzed);
    await writeStats(input.runDir, stats, input.warn);
    return { ...report, analysisStats: analysisStatsOf(stats, new Date().toISOString()) };
  } catch (e) {
    input.warn(`the anomaly scan could not run: ${reasonOf(e)}`);
    return report;
  }
}
