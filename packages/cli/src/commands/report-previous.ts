import { ranChecks, redactDeep, wasRefused, type Report } from '@smokejumper/core';
import type { PreviousPage, PreviousRun } from '@smokejumper/report';
import { comparePages, pageId } from '../analyze/compare';
import { readRunPages } from '../analyze/read-run';
import { passId } from '../analyze/stats';
import type { PageDelta, PageStats } from '../analyze/types';
import { scanFor } from '../compare/extras';
import { unreadableEarlier, type ScanResult } from '../compare/scan';
import type { RunLookup } from './run-ref';
import { readReport } from './run-files';

/** How many pages the Performance tab lists as worse than the earlier run; `worseTotal` counts the rest. */
export const PREVIOUS_WORSE_MAX = 20;

/** Where a run sits: `id` is null for a run folder outside the runs directory. */
export interface RunPlace {
  runsDir: string;
  id: string | null;
  name: string | null;
  /** the run of the same job (`CurrentRun.beside`) */
  beside?: string;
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

/**
 * The earlier run of the shared scan (the same pick as `analyze --compare`), and its report, read again for the request logs
 * (the scan keeps only a digest). `readReport` refuses a link, a file that is not a regular file, one over 20 MB and one outside the run.
 */
async function pickEarlier(place: RunPlace & { id: string }, scan: ScanResult): Promise<{ none: 'no-earlier-run' | 'unreadable' } | { dir: string; ref: string; how: 'group' | 'command-and-base-url'; report: Report }> {
  const [picked] = scan.runs;
  if (picked === undefined || scan.how === null) return { none: unreadableEarlier(scan.warnings, place.id, place.name) ? 'unreadable' : 'no-earlier-run' };
  const read = await readReport(picked.dir);
  return 'error' in read ? { none: 'unreadable' } : { dir: picked.dir, ref: picked.rec.ref, how: scan.how, report: read.report };
}

async function compareWith(place: RunPlace & { id: string }, scan: ScanResult, pages: readonly PageStats[], report: Report): Promise<PreviousRun> {
  const picked = await pickEarlier(place, scan);
  if ('none' in picked) return picked;
  const earlier = redactDeep(picked.report);
  // only the earlier pages this run also has are opened, so the work is bounded by this run and not by what the earlier report lists
  const only = new Set(pages.map(pageId));
  const compared = comparePages(pages, (await readRunPages(picked.dir, earlier, { only })).pages);
  // a page the site refused was not measured (D451): then, there is nothing that could be gone; now, it was asked for
  const refusedNow = new Set(redactDeep(report).pages.filter(wasRefused).map(passId));
  const gone = new Set(earlier.pages.filter((page) => page.kind === 'page' && ranChecks(page) && page.requestLog !== undefined).map(passId).filter((id) => !only.has(id) && !refusedNow.has(id)));
  const worse = compared.pages.map(worsePage).filter((page) => page.flags.length > 0).sort(byWorst);
  return {
    ref: picked.ref,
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
 * The change since the run `analyze` would compare with (D337): the same pick, the same limits, no new threshold. The pick is the
 * first run of the shared scan of the earlier runs (`scan`, made here when the caller has none), so the page, the terminal line and
 * `analyze --compare` take one run by one rule. The earlier run is a folder of input (D270): it is found only by the scan and read
 * only by `readReport` and `readRunPages`, its report is redacted before use, and the result is redacted again. Never throws and
 * prints nothing; a failure is `{ none: 'unreadable' }`.
 */
export async function previousRunFacts(place: RunPlace, report: Report, pages: readonly PageStats[], scan?: ScanResult): Promise<PreviousRun> {
  if (place.id === null) return { none: 'outside-runs-dir' };
  // a run with no measured page (`run --changed` that selected nothing, pages skipped or with no request log) would show every earlier page as missing
  if (pages.length === 0) return { none: 'no-pages' };
  try {
    return redactDeep(await compareWith({ ...place, id: place.id }, scan ?? (await scanFor(place, report)), pages, report));
  } catch {
    return { none: 'unreadable' };
  }
}
