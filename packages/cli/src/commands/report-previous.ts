import { redactDeep, RUN_ID_PATTERN, type Report } from '@smokejumper/core';
import { PREVIOUS_SCAN_LIMIT as REPORT_SCAN_LIMIT, type PreviousPage, type PreviousRun } from '@smokejumper/report';
import { join } from 'node:path';
import { comparePages, pageId, pickCompareRun } from '../analyze/compare';
import { readRunPages } from '../analyze/read-run';
import { passId } from '../analyze/stats';
import type { PageDelta, PageStats } from '../analyze/types';
import type { RunLookup } from './run-ref';
import { readReport, reportFromValue } from './run-files';
import { listRuns, type RunEntry } from './runs';

/** How many pages the Performance tab lists as worse than the earlier run; `worseTotal` counts the rest. */
export const PREVIOUS_WORSE_MAX = 20;
/**
 * How many of the newest run folders are opened for the earlier run, whether or not their report.json can be read. Every render
 * of `run`, `review` and `analyze` pays for this scan, and each folder is one `report.json` of up to 20 MB, so it is far under
 * analyze's 200 and a folder that cannot be read counts (D337). The number is the one the
 * sentence "No earlier run ... is among the 20 newest runs" says, so it lives in `@smokejumper/report` and is written once.
 */
export const PREVIOUS_SCAN_LIMIT = REPORT_SCAN_LIMIT;

/** Where a run sits: `id` is null for a run folder outside the runs directory. */
export interface RunPlace {
  runsDir: string;
  id: string | null;
  name: string | null;
}

/** The place of a run that `resolveRunArg` found: a run folder that is not `<runsDir>/<id>` or `<runsDir>/<name>/<id>` has `id` null. */
export const placeOf = (run: Extract<RunLookup, { ok: true }>): RunPlace => ({ runsDir: run.runsDir, id: run.id, name: run.name });

/** The two flags of `comparePages` that say a page got slower or heavier than the limits; its other flags are not shown here. */
const WORSE_FLAGS: ReadonlyArray<PreviousPage['flags'][number]> = ['regression-lcp', 'regression-transfer'];

const NO_LCP_INCREASE = Number.NEGATIVE_INFINITY;
const increaseOf = (change: PreviousPage['lcpMs']): number => change?.delta ?? NO_LCP_INCREASE;
/** by code unit, so the list does not depend on the locale */
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The largest LCP increase first, then the largest transfer increase, then path and width. */
function byWorst(a: PreviousPage, b: PreviousPage): number {
  return increaseOf(b.lcpMs) - increaseOf(a.lcpMs) || increaseOf(b.transferBytes) - increaseOf(a.transferBytes) || byText(a.path, b.path) || a.viewport - b.viewport;
}

function worsePage(page: PageDelta): PreviousPage {
  const flags = WORSE_FLAGS.filter((flag) => page.flags.includes(flag));
  return { route: page.route, path: page.path, viewport: page.viewport, lcpMs: page.lcpMs, transferBytes: page.transferBytes, flags };
}

const UNREADABLE_REPORT = ': report.json could not be read';

/**
 * Whether `listRuns` skipped a run older than this one, of the same group, because its report.json could not be read: the
 * earlier run may be that one, so the page says it could not be read and not that there is none. A run whose report cannot be
 * read has no site or command to match, so only its place tells: the same group folder, or no group for an unnamed run. A warning
 * about a plan pack, or about a run of another group, is never about the earlier run. A warning starts with the ref of the run
 * (`<id>` or `<group>/<id>`).
 */
function skippedEarlier(warnings: readonly string[], currentId: string, currentName: string | null): boolean {
  return warnings.some((text) => {
    if (!text.endsWith(UNREADABLE_REPORT)) return false;
    const ref = text.slice(0, -UNREADABLE_REPORT.length);
    const slash = ref.lastIndexOf('/');
    const id = ref.slice(slash + 1);
    const name = slash === -1 ? null : ref.slice(0, slash);
    return RUN_ID_PATTERN.test(id) && id < currentId && name === currentName;
  });
}

/**
 * The run to compare with, and its report. The scan opens at most `PREVIOUS_SCAN_LIMIT` run folders, readable or not, and keeps
 * the parsed report.json of the run `pickCompareRun` would pick so far (one at a time), so the picked report is read once.
 */
async function pickEarlier(place: RunPlace & { id: string }, report: Report): Promise<{ none: 'no-earlier-run' | 'unreadable' } | { entry: RunEntry; how: 'group' | 'command-and-base-url'; report: Report }> {
  const current = { id: place.id, name: place.name, command: report.run.command ?? report.run.mode, baseURL: report.run.baseURL };
  const seen: RunEntry[] = [];
  const kept: { entry?: RunEntry; value?: unknown } = {};
  const scan = await listRuns(place.runsDir, {
    maxFolders: PREVIOUS_SCAN_LIMIT,
    onEntry: (entry, value) => {
      seen.push(entry);
      if (pickCompareRun(current, seen)?.entry === entry) Object.assign(kept, { entry, value });
    },
  });
  const picked = pickCompareRun(current, scan.runs);
  if (picked === null) return { none: skippedEarlier(scan.warnings, place.id, place.name) ? 'unreadable' : 'no-earlier-run' };
  // listRuns and readReport both refuse a link, a file that is not a regular file, one over 20 MB and one outside the run
  const read = kept.entry === picked.entry ? reportFromValue(kept.value, join(picked.entry.dir, 'report.json')) : await readReport(picked.entry.dir);
  return 'error' in read ? { none: 'unreadable' } : { ...picked, report: read.report };
}

async function compareWith(place: RunPlace & { id: string }, report: Report, pages: readonly PageStats[]): Promise<PreviousRun> {
  const picked = await pickEarlier(place, report);
  if ('none' in picked) return picked;
  const earlier = redactDeep(picked.report);
  // only the earlier pages this run also has are opened, so the work is bounded by this run and not by what the earlier report lists
  const only = new Set(pages.map(pageId));
  const compared = comparePages(pages, (await readRunPages(picked.entry.dir, earlier, { only })).pages);
  const gone = new Set(earlier.pages.filter((page) => page.kind === 'page' && page.skipped === undefined && page.requestLog !== undefined).map(passId).filter((id) => !only.has(id)));
  const worse = compared.pages.map(worsePage).filter((page) => page.flags.length > 0).sort(byWorst);
  return {
    ref: picked.entry.ref,
    startedAt: earlier.run.startedAt,
    how: picked.how,
    compared: compared.pages.length,
    worseTotal: worse.length,
    worse: worse.slice(0, PREVIOUS_WORSE_MAX),
    newPages: compared.onlyInCurrent.length,
    gonePages: gone.size,
  };
}

/**
 * The change since the run `analyze` would compare with (D337): the same pick, the same limits, no new threshold. The earlier
 * run is a folder of input (D270): it is found only by `listRuns` and read only by `readReport` and `readRunPages`, its report
 * is redacted before use, and the result is redacted again. Never throws and prints nothing; a failure is `{ none: 'unreadable' }`.
 */
export async function previousRunFacts(place: RunPlace, report: Report, pages: readonly PageStats[]): Promise<PreviousRun> {
  if (place.id === null) return { none: 'outside-runs-dir' };
  // a run with no measured page (`run --changed` that selected nothing, pages skipped or with no request log) would show every earlier page as missing
  if (pages.length === 0) return { none: 'no-pages' };
  try {
    return redactDeep(await compareWith({ ...place, id: place.id }, report, pages));
  } catch {
    return { none: 'unreadable' };
  }
}
