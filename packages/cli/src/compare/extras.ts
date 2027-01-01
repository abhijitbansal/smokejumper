import { redactDeep, type Report } from '@smokejumper/core';
import { COMPARE_RUNS_MAX, failedRunOf, type CompareExtras,type ComparedRun, type PreviousNone } from '@smokejumper/report';
import { pageId } from '../analyze/compare';
import { readRunPages } from '../analyze/read-run';
import type { PageStats } from '../analyze/types';
import { readReport } from '../commands/run-files';
import { coverageOf } from './coverage';
import { historyOf, trendsOf } from './history';
import { configRows, notCheckedOf, notesOf, sizesChanged } from './notes';
import { measuresOfRec, measuresOfStats, pageChanges, type Measure } from './pages';
import { recordOf, type RunRec } from './record';
import { problemRows } from './rows';
import { compareRuns } from './rule';
import { scanEarlier, unreadableEarlier, type EarlierRun, type ScanLimits, type ScanResult } from './scan';

/** Where a run sits in the runs directory: `id` is null for a run folder outside it. */
export interface Place {
  runsDir: string;
  id: string | null;
  name: string | null;
  beside?: string;
}

const EMPTY_SCAN: ScanResult = { runs: [], how: null, warnings: [], cut: false };

/** The one scan of the earlier runs of this run (group, else command and base URL); empty for a run outside the runs directory. */
export async function scanFor(place: Place, report: Report, limits?: ScanLimits): Promise<ScanResult> {
  if (place.id === null) return EMPTY_SCAN;
  const current = { id: place.id, name: place.name, command: report.run.command ?? report.run.mode, baseURL: report.run.baseURL, ...(place.beside === undefined ? {} : { beside: place.beside }) };
  return limits === undefined ? scanEarlier(place.runsDir, current) : scanEarlier(place.runsDir, current, limits);
}

export interface CompareInput {
  /** this run, as the page is drawn */
  report: Report;
  place: Place;
  /** the pages of this run with their request logs read; null when they could not be read */
  stats: readonly PageStats[] | null;
  scan: ScanResult;
  /** the earlier run `compare.json` or `--with` names; null for the default pick */
  chosen: EarlierRun | null;
}

type Entry = EarlierRun & { how: ComparedRun['how'] };

/**
 * The pages of the earlier run with their request logs, from its folder (input, D270): the report through `readReport`, redacted,
 * and only the pages this run has. Null when the folder cannot be read; the comparison then goes on with LCP from report.json alone.
 */
async function transferMeasures(dir: string, only: ReadonlySet<string>): Promise<Measure[] | null> {
  try {
    const read = await readReport(dir);
    if ('error' in read) return null;
    return measuresOfStats((await readRunPages(dir, redactDeep(read.report), { only })).pages);
  } catch {
    return null;
  }
}

function sizesOf(then: RunRec, now: RunRec): Pick<ComparedRun, 'sizes'> {
  const sizes = sizesChanged(then, now);
  return sizes === null ? {} : { sizes };
}

async function compareOne(entry: Entry, now: RunRec, stats: readonly PageStats[] | null, readLogs: boolean): Promise<ComparedRun> {
  const { rec: then } = entry;
  const comparison = compareRuns(then, now);
  const before = readLogs && stats !== null ? await transferMeasures(entry.dir, new Set(stats.map(pageId))) : null;
  const transferCompared = before !== null && stats !== null;
  const changes = transferCompared ? pageChanges(measuresOfStats(stats), before) : pageChanges(measuresOfRec(now), measuresOfRec(then));
  return {
    ref: then.ref,
    startedAt: then.startedAt,
    command: then.command,
    baseURL: then.baseURL,
    toolVersion: then.toolVersion,
    verdict: then.verdict,
    ...(then.commit === null ? {} : { commit: then.commit }),
    ...(then.branch === null ? {} : { branch: then.branch }),
    how: entry.how,
    fresh: problemRows(comparison.fresh, true),
    fixed: problemRows(comparison.fixed, false),
    nowGating: problemRows(comparison.nowGating, true),
    still: comparison.still,
    nowIgnored: comparison.nowIgnored,
    unseen: comparison.unseen,
    notCompared: comparison.notCompared,
    notChecked: notCheckedOf(then, now, comparison),
    slower: changes.slower,
    faster: changes.faster,
    transferCompared,
    config: configRows(then, now),
    coverage: coverageOf(then, now, comparison),
    notes: notesOf(then, now),
    ...sizesOf(then, now),
  };
}

/**
 * The runs the page compares with: up to 10 of the scan, newest first. A chosen run that the 10 do not hold goes first, and the 10th
 * of the scan gives way to it, so that the list stays at 10 and the page, which reads at most 10, opens on the chosen run (finding H1).
 * A chosen run in the list is marked and stays where it is.
 */
function entriesOf(scan: ScanResult, chosen: EarlierRun | null): Entry[] {
  const how = scan.how ?? 'group';
  const list: Entry[] = scan.runs.slice(0, COMPARE_RUNS_MAX).map((run) => ({ ...run, how }));
  if (chosen === null) return list;
  const at = list.findIndex((e) => e.rec.ref === chosen.rec.ref);
  if (at === -1) return [{ ...chosen, how: 'chosen' }, ...list.slice(0, COMPARE_RUNS_MAX - 1)];
  // the default pick, named, is still the default pick: "chosen" means a run the report would not have picked
  if (at !== 0) list[at] = { ...(list[at] as Entry), how: 'chosen' };
  return list;
}

function noneOf(place: Place, now: RunRec, scan: ScanResult): PreviousNone {
  if (place.id === null) return 'outside-runs-dir';
  return unreadableEarlier(scan.warnings, now.runId, now.name) ? 'unreadable' : 'no-earlier-run';
}

/** The runs with the line about a failed earlier run on the one the page opens on; no further file is read (D423). */
function withFailedRun(runs: ComparedRun[], selected: string | null, now: RunRec): ComparedRun[] {
  const chosen = runs.find((r) => r.ref === selected);
  const failedBefore = chosen === undefined ? undefined : failedRunOf(runs, chosen, now.verdict);
  return failedBefore === undefined ? runs : runs.map((r) => (r === chosen ? { ...r, failedBefore } : r));
}

/**
 * What the Compare tab draws (design, section 4): the comparison with each of up to 10 earlier runs (the chosen one first, when the 10 newest do not hold it), the
 * history strip and the trends, all from the one `scan`. Only the default pick and the chosen run have their request logs read, for
 * transfer; every other comparison and the trends use what report.json holds. A run that cannot be compared is left out; the result
 * is redacted again, as every text of an earlier run is input. Never throws for an earlier run's folder.
 */
export async function buildCompareExtras({ report, place, stats, scan, chosen }: CompareInput): Promise<CompareExtras> {
  const now = recordOf(report);
  const entries = entriesOf(scan, chosen);
  if (entries.length === 0) {
    return { runs: [], selected: null, none: noneOf(place, now, scan), history: [], historyCut: false, trends: [], trendsTotal: 0 };
  }
  const withLogs = new Set([scan.runs[0]?.rec.ref, chosen?.rec.ref]);
  const runs: ComparedRun[] = [];
  for (const entry of entries) {
    try {
      runs.push(await compareOne(entry, now, stats, withLogs.has(entry.rec.ref)));
    } catch {
      // one earlier run that cannot be compared leaves its row out, never the others
    }
  }
  const { points, cut, chain } = historyOf(now, scan.runs.map((run) => run.rec));
  const { trends, total } = trendsOf(now, chain);
  const selected = chosen?.rec.ref ?? scan.runs[0]?.rec.ref ?? null;
  const opened = runs.some((r) => r.ref === selected) ? selected : (runs[0]?.ref ?? null);
  return redactDeep({ runs: withFailedRun(runs, opened, now), selected: opened, history: points, historyCut: cut, trends, trendsTotal: total });
}
