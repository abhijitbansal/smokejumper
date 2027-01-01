import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { RUN_ID_PATTERN } from '@smokejumper/core';
import { readReport } from '../commands/run-files';
import { scanRuns, type RunLocation } from '../commands/run-ref';
import { siteKey } from '../provenance/shown';
import { recordOf, type RunRec } from './record';

/**
 * The bounds of the one scan that feeds the picker, the earlier run, the terminal line, the history and the trends (design,
 * section 4): up to 60 of the newest older run folders are opened, up to 20 matching runs are kept, and at most 60 MB of
 * `report.json` are read in all. The page says when a bound shortened the scan.
 */
export const SCAN_FOLDERS = 60;
export const SCAN_MATCHES = 20;
export const SCAN_BYTES = 60 * 1024 * 1024;

export interface ScanLimits {
  folders: number;
  matches: number;
  bytes: number;
}

export const SCAN_LIMITS: ScanLimits = { folders: SCAN_FOLDERS, matches: SCAN_MATCHES, bytes: SCAN_BYTES };

/** The run the scan is for: what decides which earlier runs match. */
export interface CurrentRun {
  id: string;
  name: string | null;
  command: string;
  baseURL: string;
  /** the id of the run that the same job did beside this one (`ci.test: both`), which is not an earlier run */
  beside?: string;
}

/** An earlier run: its digest, and the folder it was read from (only a comparison with it opens its request logs). */
export interface EarlierRun {
  rec: RunRec;
  dir: string;
}

export interface ScanResult {
  /** newest first, at most `limits.matches` */
  runs: EarlierRun[];
  /** how `runs` were chosen; null when there are none */
  how: 'group' | 'command-and-base-url' | null;
  /** `<ref>: report.json could not be read`, for a folder that held a report that was not read */
  warnings: string[];
  /** a bound stopped the scan before every older folder was looked at */
  cut: boolean;
}

const UNREADABLE_REPORT = ': report.json could not be read';

/**
 * Whether the scan skipped a run older than this one, of the same group, because its report.json could not be read: the earlier run
 * may be that one, so the page says it could not be read and not that there is none. A run whose report cannot be read has no site
 * or command to match, so only its place tells: the same group folder, or no group for an unnamed run. A warning about a run of
 * another group is never about the earlier run. A warning starts with the ref of the run (`<id>` or `<group>/<id>`).
 */
export function unreadableEarlier(warnings: readonly string[], currentId: string, currentName: string | null): boolean {
  return warnings.some((text) => {
    if (!text.endsWith(UNREADABLE_REPORT)) return false;
    const ref = text.slice(0, -UNREADABLE_REPORT.length);
    const slash = ref.lastIndexOf('/');
    const id = ref.slice(slash + 1);
    const name = slash === -1 ? null : ref.slice(0, slash);
    return RUN_ID_PATTERN.test(id) && id < currentId && name === currentName;
  });
}

/** The size of the run's report.json, `missing` when there is none (a plan pack, a run in progress), or `unreadable`. */
async function reportSize(dir: string): Promise<number | 'missing' | 'unreadable'> {
  try {
    return (await lstat(join(dir, 'report.json'))).size;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
}

interface Candidate extends EarlierRun {
  inGroup: boolean;
  sameSite: boolean;
}

/**
 * The earlier runs of the group, else of the same command and base URL, of the run `current`, in one pass over the newest older
 * run folders (D337, D270). A run folder is input: each report.json is read by `readReport` (a regular file of at most 20 MB inside
 * the run, never through a link), reduced to its digest with the text redacted, and dropped, so one report is in memory at a time. A
 * folder with no report.json (a plan pack) is skipped; one whose report cannot be read is a warning. Never throws for a run folder
 * that is unreadable; a runs folder that is not there has no runs.
 */
export async function scanEarlier(runsDir: string, current: CurrentRun, limits: ScanLimits = SCAN_LIMITS): Promise<ScanResult> {
  const older = (await scanRuns(runsDir)).filter((location) => location.id < current.id && location.id !== current.beside);
  const found: Candidate[] = [];
  const warnings: string[] = [];
  let bytes = 0;
  let inGroup = 0;
  let sameSite = 0;
  let looked = 0;
  for (const location of older.slice(0, limits.folders)) {
    if (inGroup >= limits.matches || (current.name === null && sameSite >= limits.matches)) break;
    const size = await reportSize(location.dir);
    if (size === 'missing') {
      looked++;
      continue;
    }
    if (size !== 'unreadable' && bytes + size > limits.bytes) break;
    looked++;
    const candidate = await read(location, current, warnings);
    if (candidate === null) continue;
    bytes += size === 'unreadable' ? 0 : size;
    found.push(candidate);
    if (candidate.inGroup) inGroup++;
    if (candidate.sameSite) sameSite++;
  }
  const picked = current.name !== null && inGroup > 0 ? found.filter((c) => c.inGroup) : found.filter((c) => c.sameSite);
  const how = picked.length === 0 ? null : current.name !== null && inGroup > 0 ? 'group' : 'command-and-base-url';
  return {
    runs: picked.slice(0, limits.matches).map(({ rec, dir }) => ({ rec, dir })),
    how,
    warnings,
    cut: looked < older.length || picked.length > limits.matches,
  };
}

/** The digest of the run at `location` with how it matches `current`; null for a run that is not a candidate or cannot be read (a warning is added). */
async function read(location: RunLocation, current: CurrentRun, warnings: string[]): Promise<Candidate | null> {
  const report = await readReport(location.dir);
  if ('error' in report) {
    warnings.push(`${location.ref}${UNREADABLE_REPORT}`);
    return null;
  }
  const rec = { ...recordOf(report.report), ref: location.ref };
  // a run that measured no page has nothing to compare with: `run --changed` that selected nothing
  if (rec.pageCount === 0) return null;
  return {
    rec,
    dir: location.dir,
    inGroup: current.name !== null && location.name === current.name,
    sameSite: rec.command === current.command && siteKey(rec.baseURL) === siteKey(current.baseURL),
  };
}
