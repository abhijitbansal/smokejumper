import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { Command } from 'commander';
import { redactDeep, type Report } from '@smokejumper/core';
import { type ComparedRun } from '@smokejumper/report';
import { renderHtml } from '../report-page';
import { CHOICE_FILE, choiceText } from '../compare/choice';
import { scanFor } from '../compare/extras';
import { recordOf, type RunRec } from '../compare/record';
import type { EarlierRun } from '../compare/scan';
import { compareLines } from '../compare/text';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { jsonText, plainLine } from '../text';
import { buildReportExtras, loadExtrasSources } from './report-extras';
import { placeOf } from './report-previous';
import { readReport, usageError, writeRunFiles } from './run-files';
import { withShareCopies } from './share-copy';
import { resolveRunArg, type RunLookup } from './run-ref';
import { guarded, type GlobalOptions } from './shared';

export interface CompareOptions extends GlobalOptions {
  with?: string;
  json?: boolean;
}

type Found = Extract<RunLookup, { ok: true }>;

/** A run the command works on: where it is, its report, and its digest. */
interface Side {
  found: Found;
  report: Report;
  rec: RunRec;
}

async function sameFolder(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  try {
    return (await realpath(a)) === (await realpath(b));
  } catch {
    return false;
  }
}

/** The run `ref` names, with its report read through `readReport` (a regular file inside the run, at most 20 MB), or the message to print. */
async function sideOf(io: Io, options: CompareOptions, ref: string | undefined, flag: string): Promise<Side | string> {
  const found = await resolveRunArg(io, options, ref, 'report.json');
  if (!found.ok) return `${flag}${found.message}`;
  const read = await readReport(found.dir);
  if ('error' in read) return `${flag}${read.error}`;
  return { found, report: read.report, rec: recordOf(read.report) };
}

/** The newer of two runs by run id (it starts with the UTC time), then by start time; the older is always "then". */
const isNewer = (a: RunRec, b: RunRec): boolean => (a.runId === b.runId ? a.startedAt > b.startedAt : a.runId > b.runId);

const refOfSide = (side: Side): string => side.found.ref ?? side.rec.ref;

/** The run to compare with when `--with` is not given: the first of the one scan, which is the pick of the report and of `analyze`. */
async function defaultPick(now: Side): Promise<EarlierRun | null> {
  const scan = await scanFor(placeOf(now.found), now.report);
  return scan.runs[0] ?? null;
}

/**
 * `smokejumper compare [run] [--with <run>] [--json]`: compares a run (default: the latest) with another (default: the one the
 * report would pick), prints the result, keeps the choice in the newer run's `compare.json` and draws `report.html` and its
 * shareable copies again with that comparison first, through the run folder's safe writers (D270). The older of the two is always
 * "then". Exit 0, or 2 for a run that cannot be found or read, the same run twice, or no earlier run. It never opens a browser and
 * never gates. A run outside the runs directory named by `--with` is drawn once and its choice is not kept: `compare.json` holds
 * only a place in the runs directory.
 */
export async function runCompare(runArg: string | undefined, options: CompareOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const first = await sideOf(io, options, runArg, '');
    if (typeof first === 'string') return usageError(io, first);
    const other = options.with === undefined ? null : await sideOf(io, options, options.with, '--with: ');
    if (typeof other === 'string') return usageError(io, other);
    if (other !== null && (await sameFolder(first.found.dir, other.found.dir))) return usageError(io, `compare needs two different runs; "${plainLine(refOfSide(first))}" is the same run twice`);
    if (other !== null && first.rec.runId === other.rec.runId && first.rec.startedAt === other.rec.startedAt) return usageError(io, `the two runs have one run id, ${plainLine(first.rec.runId)}; name them by group`);
    const [now, then] = other === null || isNewer(first.rec, other.rec) ? [first, other] : [other, first];
    const older: EarlierRun | null = then === null ? await defaultPick(now) : { rec: { ...then.rec, ref: refOfSide(then) }, dir: then.found.dir };
    if (older === null) return usageError(io, 'no earlier run to compare with; name one with --with <run>');
    setOutcome(io, 'compare', { runRef: refOfSide(now), withRef: older.rec.ref });

    // the folder is input (D270): the page, and the shareable copies made from it, are drawn from the redacted report
    const shown = redactDeep(now.report);
    const place = placeOf(now.found);
    const extras = await buildReportExtras(now.found.dir, shown, { ...(await loadExtrasSources(io, options)), place, chosen: older, onWarning: (text) => io.err(text) });
    const comparison: ComparedRun | undefined = extras.compare?.runs.find((run) => run.ref === older.rec.ref);
    if (comparison === undefined) return usageError(io, `could not compare ${plainLine(refOfSide(now))} with ${plainLine(older.rec.ref)}`);

    // only a place in the runs directory is kept: a later `review` or `analyze` finds the run again by `resolveRunRef`
    // a later redraw of a folder outside the runs directory has no place to look for the choice, and a choice that names a run outside is not found again
    const outside = now.found.id === null ? now : then !== null && then.found.ref === null ? then : null;
    const persisted = outside === null;
    const files: Array<readonly [string, string]> = [['report.html', renderHtml(shown, extras)]];
    if (persisted) files.push([CHOICE_FILE, choiceText(older.rec.ref)]);
    const written = await writeRunFiles(now.found.dir, '', await withShareCopies(now.found.dir, shown.run.id, files, (text) => io.err(`warning: ${text}\n`)));
    if (!written.ok) return usageError(io, written.message);
    setOutcome(io, 'compare', { persisted });
    if (outside !== null) io.err(`warning: ${plainLine(outside.found.dir)} is outside the runs directory, so the choice was not kept in ${CHOICE_FILE}; a ${CHOICE_FILE} that is already there, if any, still applies to a later review or analyze, and without one they draw the page with the run they would pick\n`);

    const reportLine = `report: ${join(now.found.dir, 'report.html')}\n`;
    if (options.json) {
      io.out(`${jsonText({ now: refOfSide(now), then: older.rec.ref, persisted, comparison })}\n`);
      io.err(reportLine);
    } else {
      io.out(`${compareLines(comparison, refOfSide(now), now.rec.verdict).join('\n')}\n${reportLine}`);
    }
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('compare')
    .description('compare a run with an earlier one, print what is new, fixed and slower, and draw the report again with that comparison first')
    .argument('[run]', 'a run directory, a run id, <name>, <name>/<id>, or "latest" (default)')
    .option('--with <run>', 'the run to compare with (default: the one the report would pick); the older of the two is always "then"')
    .option('--json', 'print the comparison as JSON on stdout')
    .action(async (run: string | undefined, _opts: CompareOptions, cmd: Command) => {
      setCode(await runCompare(run, cmd.optsWithGlobals<CompareOptions>(), io));
    });
}
