/**
 * `smokejumper report [run] --live` (D413): the report of a run served on this computer, where Save writes
 * `smokejumper/ignore.json`. It draws the page as `compare` does, in memory, and changes nothing in the run folder. It runs
 * until Ctrl-C. The address holds the key, so it is printed once and goes into no warning and no log.
 */
import { redactDeep, type Report } from '@smokejumper/core';
import { renderLiveHtml, type ReportExtras } from '@smokejumper/report';
import { listenForInterrupt } from '../auth/interrupt';
import { buildReportExtras, loadExtrasSources } from '../commands/report-extras';
import { placeOf } from '../commands/report-previous';
import type { ReportOptions } from '../commands/report';
import { readReport, usageError } from '../commands/run-files';
import { resolveRunArg } from '../commands/run-ref';
import { guarded } from '../commands/shared';
import { ciIsSet } from '../env';
import { openerFor, type Io } from '../io';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { plainLine } from '../text';
import { liveIgnores } from './ignores';
import { startLiveServer, type LiveServer } from './server';

/** The flags of `report` that write a file or print a path instead of serving. */
const NOT_WITH_LIVE: Record<string, string> = { json: '--json', zip: '--zip', withTraces: '--with-traces', force: '--force' };

export interface LiveSource {
  /** the folder of the config, where `smokejumper/ignore.json` is */
  root: string;
  runDir: string;
  /** redacted */
  report: Report;
  /** `<name>/<id>` or the folder of the run, for the messages of the page */
  runRef: string;
  extras: ReportExtras;
}

export function liveServerFor(source: LiveSource): Promise<LiveServer> {
  const ignores = liveIgnores({ root: source.root, report: source.report, runRef: source.runRef, runDir: source.runDir });
  return startLiveServer({ runDir: source.runDir, ignores, page: (token) => renderLiveHtml(source.report, source.extras, token) });
}

/** Why a run has nothing to save, or null: a run that reads no ignore file is not served at all. */
function nothingToSave(report: Report): string | null {
  if (report.run.anonymous === true) return 'is a crawl of another site, which reads no ignore file';
  return report.run.config?.file === null ? 'had no config, so it reads no ignore file' : null;
}

/** What the server is started with, or the message that stops the command. */
async function sourceOf(io: Io, options: ReportOptions, runArg: string | undefined): Promise<LiveSource | string> {
  const found = await resolveRunArg(io, options, runArg, 'report.json');
  if (!found.ok) return found.message;
  const read = await readReport(found.dir);
  if ('error' in read) return read.error;
  const nothing = nothingToSave(read.report);
  const runRef = found.ref ?? found.dir;
  if (nothing !== null) return `run ${plainLine(runRef)} ${nothing}, so there is nothing to save; open it with smokejumper report`;
  const { cwd, config, search } = await loadProjectConfig(io, { ...options, needed: true });
  if (!config) return noConfigMessage(cwd, 'init', search);
  // the folder is input (D270): the page is drawn from the redacted report, and the ids are looked up in it
  const report = redactDeep(read.report);
  const sources = { ...(await loadExtrasSources(io, options)), place: placeOf(found), onWarning: (text: string) => io.err(text) };
  return { root: config.root, runDir: found.dir, report, runRef, extras: await buildReportExtras(found.dir, report, sources) };
}

/** Opens the browser as `report` does; the address is printed already, so a failure says no more than that. */
async function openBrowser(io: Io, options: ReportOptions, url: string): Promise<void> {
  if (options.print === true || ciIsSet(io.env) || !io.stdoutIsTTY || openerFor(io.platform) === null) return;
  try {
    await io.open(url);
  } catch {
    io.err('warning: could not open a browser; open the address above\n');
  }
}

/** Serves until Ctrl-C, SIGTERM or a closed terminal; the signals are listened for before the address is said. */
async function serve(io: Io, options: ReportOptions, source: LiveSource): Promise<void> {
  const interrupt = listenForInterrupt();
  try {
    const server = await liveServerFor(source);
    io.out(`report: ${server.url}\nIt runs until you press Ctrl-C, and only this computer can reach it.\n`);
    await openBrowser(io, options, server.url);
    if (!interrupt.signal.aborted) await new Promise<void>((resolve) => interrupt.signal.addEventListener('abort', () => resolve(), { once: true }));
    await server.close();
  } finally {
    interrupt.release();
  }
}

export async function runLiveReport(runArg: string | undefined, options: ReportOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const given = options as ReportOptions & Record<string, unknown>;
    const other = Object.keys(NOT_WITH_LIVE).find((key) => given[key] !== undefined && given[key] !== false);
    if (other !== undefined) return usageError(io, `--live cannot go with ${NOT_WITH_LIVE[other]}: it serves the report and writes no copy of it`);
    const source = await sourceOf(io, options, runArg);
    if (typeof source === 'string') return usageError(io, source);
    await serve(io, options, source);
    return 0;
  });
}
