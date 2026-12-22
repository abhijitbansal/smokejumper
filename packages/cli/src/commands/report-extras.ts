import { resolve } from 'node:path';
import { redactText, type Report } from '@smokejumper/core';
import type { NetworkCall, NetworkPage, NetworkSummary, PerfConfigFacts, ReportExtras, RouteSpecFacts } from '@smokejumper/report';
import { BUDGET_KEYS, CONFIG_REFERENCE, loadSpecs, type ResolvedConfig, type Spec } from '@smokejumper/spec';
import { readRunPages } from '../analyze/read-run';
import type { AnalysisStats, CallRef, PageStats } from '../analyze/types';
import type { Io } from '../io';
import { loadProjectConfig } from '../project-config';
import { resolveChoice } from '../compare/choice';
import { buildCompareExtras, scanFor } from '../compare/extras';
import type { EarlierRun, ScanResult } from '../compare/scan';
import { placeOf, previousRunFacts, type RunPlace } from './report-previous';
import type { RunLookup } from './run-ref';
import type { GlobalOptions } from './shared';

/** How many slow calls a page of the Network tab keeps: the tab is a summary, `analyze` has the rest. */
export const NETWORK_TOP_CALLS = 3;
/** How many failed and how many cancelled calls of a page pass the tab lists (D407). */
export const NETWORK_PROBLEM_CALLS = 25;
/** How many failed and cancelled calls the whole page lists; one failed call of every failing pass is listed whatever this says. */
export const NETWORK_LISTED_MAX = 1000;
/** A longer path is cut to its first 299 characters and `…`: a request log can hold a very long query. */
export const NETWORK_PATH_MAX = 300;
/** The same for the other texts of a call, which a request log file holds at any length. */
const METHOD_MAX = 20;
const TYPE_MAX = 30;
const FAILURE_MAX = 200;

const ELLIPSIS = '…';

function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let keep = max - 1;
  // never leave half of a surrogate pair at the cut
  const last = text.charCodeAt(keep - 1);
  if (last >= 0xd800 && last <= 0xdbff) keep--;
  return text.slice(0, keep) + ELLIPSIS;
}

/** The fields of a call that the report shows, copied by allowlist; a key is present only when the stats have it. */
function callOf(call: CallRef): NetworkCall {
  const out: NetworkCall = { method: cutText(call.method, METHOD_MAX), path: cutText(call.path, NETWORK_PATH_MAX) };
  if (call.status !== undefined) out.status = call.status;
  if (call.failure !== undefined) out.failure = cutText(call.failure, FAILURE_MAX);
  if (call.ms !== undefined) out.ms = call.ms;
  if (call.transferBytes !== undefined) out.transferBytes = call.transferBytes;
  if (call.pageDidNotLoad === true) out.pageDidNotLoad = true;
  return out;
}

/** A failed or a cancelled call: its type is shown too. */
const problemOf = (call: CallRef): NetworkCall => ({ ...callOf(call), resourceType: cutText(call.resourceType, TYPE_MAX) });

/** How many calls of each page are listed. */
interface Share {
  failed: number;
  cancelled: number;
}

/**
 * The calls listed for each page within `NETWORK_LISTED_MAX`, in page order: one failed call of every failing pass first (its row
 * says why it failed), then the other failed calls, then the cancelled ones.
 */
function sharesOf(pages: readonly PageStats[]): Share[] {
  let left = Math.max(0, NETWORK_LISTED_MAX - pages.filter((p) => p.failed.length > 0).length);
  const take = (wanted: number): number => {
    const got = Math.min(wanted, left);
    left -= got;
    return got;
  };
  const failed = pages.map((p) => (p.failed.length === 0 ? 0 : 1 + take(Math.min(p.failed.length, NETWORK_PROBLEM_CALLS) - 1)));
  return pages.map((p, i) => ({ failed: failed[i] as number, cancelled: take(Math.min(p.cancelled.length, NETWORK_PROBLEM_CALLS)) }));
}

function pageOf(stats: PageStats, listed: Share): NetworkPage {
  const { requests, transferBytes, share } = stats.thirdParty;
  return {
    route: stats.route,
    viewport: stats.viewport,
    requestLog: stats.requestLog,
    requests: stats.requests,
    transferBytes: stats.transferBytes,
    failedCount: stats.failedCount,
    failed: stats.failed.slice(0, listed.failed).map(problemOf),
    cancelledCount: stats.cancelledCount,
    cancelled: stats.cancelled.slice(0, listed.cancelled).map(problemOf),
    slowest: stats.slowest.slice(0, NETWORK_TOP_CALLS).map(callOf),
    thirdParty: { requests, transferBytes, share },
  };
}

/** One entry per page of the stats, in their order, and the page passes that had no usable log. Pure. */
export function networkSummary(pages: readonly PageStats[], notAnalyzed: AnalysisStats['notAnalyzed']): NetworkSummary {
  const shares = sharesOf(pages);
  return {
    pages: pages.map((p, i) => pageOf(p, shares[i] as Share)),
    notAnalyzed: notAnalyzed.map((n) => ({ route: n.route, viewport: n.viewport, reason: n.reason })),
  };
}

const byId = (a: Spec, b: Spec): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The purpose, summary, criticality, tags, budgets and review stamp of each route: the spec with the smallest id wins a route two specs share. Free text is redacted. Pure. */
export function specFacts(specs: readonly Spec[]): RouteSpecFacts[] {
  const facts = new Map<string, RouteSpecFacts>();
  for (const spec of [...specs].sort(byId)) {
    const { route, purpose, summary, criticality, tags, budgets, reviewed } = spec.frontmatter;
    if (facts.has(route)) continue;
    const entry: RouteSpecFacts = { route, purpose: redactText(purpose) };
    if (summary !== undefined) entry.summary = redactText(summary);
    if (criticality !== undefined) entry.criticality = criticality;
    if (tags !== undefined) entry.tags = [...tags];
    if (reviewed !== undefined) {
      entry.reviewed = { at: reviewed.at };
      if (reviewed.model !== undefined) entry.reviewed.model = redactText(reviewed.model);
      if (reviewed.harness !== undefined) entry.reviewed.harness = redactText(reviewed.harness);
    }
    if (budgets !== undefined) {
      const copy: NonNullable<RouteSpecFacts['budgets']> = {};
      for (const key of BUDGET_KEYS) {
        const limit = budgets[key];
        if (limit !== undefined) copy[key] = limit;
      }
      entry.budgets = copy;
    }
    facts.set(route, entry);
  }
  return [...facts.values()];
}

/** The page-weight threshold, the three slow limits and the switch that makes budgets gate. Pure. */
export function perfFacts(perf: ResolvedConfig['perf']): PerfConfigFacts {
  return { heavyPageKb: perf.heavyPageKb, gateBudgets: perf.gateBudgets === true, slowApiMs: perf.slowApiMs, slowWarnMs: perf.slowWarnMs, slowFailMs: perf.slowFailMs };
}

/** What each setting of the stored config does, for the page (`report` may not import `spec`). A key with no row has no line. */
function settingDocs(config: NonNullable<Report['run']['config']>): Record<string, string> {
  const held = new Set(config.settings.map((s) => s.key));
  return Object.fromEntries(CONFIG_REFERENCE.filter((row) => held.has(row.path)).map((row) => [row.path, row.doc]));
}

export interface ExtrasSources {
  specs?: readonly Spec[];
  perf?: ResolvedConfig['perf'];
  /** where the run sits in the runs directory; with it the Performance tab says what changed since the previous run (D337) */
  place?: RunPlace;
  /** where a sentence for stderr goes (a `compare.json` that cannot be used); without it the sentence is dropped, as the other warnings of the build are */
  onWarning?: (text: string) => void;
  /** the earlier run to compare with, given by `smokejumper compare`; without it the run folder's `compare.json` says, else the default pick */
  chosen?: EarlierRun;
  /** what `readRunReads` already read for this run and place; without it `buildReportExtras` reads it */
  reads?: RunReads;
}

/** What is read once from the run folders for one render, and for the scan of a finished run (D406). */
export interface RunReads {
  /** the statistics of this run's page passes, with up to `NETWORK_PROBLEM_CALLS` failed and cancelled calls each; null when they could not be read */
  read: Awaited<ReturnType<typeof readRunPages>> | null;
  /** the one scan of the earlier runs; null with no place, or when it failed */
  scan: ScanResult | null;
}

/** Never throws: a part that cannot be read is null. */
export async function readRunReads(runDir: string, report: Report, place?: RunPlace): Promise<RunReads> {
  const read = await readRunPages(runDir, report, { problemCalls: NETWORK_PROBLEM_CALLS }).catch(() => null);
  const scan = place === undefined ? null : await scanFor(place, report).catch(() => null);
  return { read, scan };
}

/**
 * The parts that read the earlier runs, from one scan of them: the change since the previous run (`previous`) and the Compare tab
 * (`compare`). Each is left out when it cannot be built, so a render never fails for an earlier run's folder.
 */
async function addComparisons(extras: ReportExtras, runDir: string, report: Report, place: RunPlace, reads: RunReads, sources: ExtrasSources): Promise<void> {
  const onWarning = sources.onWarning ?? (() => undefined);
  const { scan } = reads;
  if (scan === null) return;
  const stats = reads.read?.pages ?? null;
  if (stats !== null) extras.previous = await previousRunFacts(place, report, stats, scan);
  try {
    const now = { runId: report.run.id };
    const chosen = sources.chosen ?? (place.id === null ? null : await resolveChoice({ runsDir: place.runsDir, runDir, now, scan, warn: onWarning }));
    extras.compare = await buildCompareExtras({ report, place, stats, scan, chosen });
  } catch {
    // the page is drawn without a Compare tab
  }
}

/**
 * What `renderHtml` takes beside the report: the request logs of the run folder, summarised, and the spec and perf facts
 * of `sources`, and, with `sources.place`, the change since the previous run (D337) from the page stats read here. Never
 * throws and prints nothing: a part that cannot be built is left out, and the warnings of `readRunPages` are dropped
 * (`analyze` is the command that prints them).
 */
export async function buildReportExtras(runDir: string, report: Report, sources: ExtrasSources = {}): Promise<ReportExtras> {
  const extras: ReportExtras = {};
  const reads = sources.reads ?? (await readRunReads(runDir, report, sources.place));
  try {
    const { pages = [], notAnalyzed = [] } = reads.read ?? {};
    if (pages.length > 0 || notAnalyzed.length > 0) extras.network = networkSummary(pages, notAnalyzed);
  } catch {
    // the report is still written, without a Network tab
  }
  // the stats of this run are read once, above; without them there is no `previous` and no transfer to compare
  if (sources.place !== undefined) await addComparisons(extras, runDir, report, sources.place, reads, sources);
  try {
    if (sources.specs !== undefined) extras.specs = specFacts(sources.specs);
    if (sources.perf !== undefined) extras.perf = perfFacts(sources.perf);
    if (report.run.config !== undefined) extras.settingDocs = settingDocs(report.run.config);
  } catch {
    // the same: a part that cannot be built is left out
  }
  return extras;
}

/**
 * The extras that draw the page of a run found by `resolveRunArg` again, in memory, as `compare` and `report --live` draw it: the
 * run folder's request logs, the project's specs and perf settings when there is a config, and the earlier runs. Never throws.
 */
export async function redrawExtras(
  io: Io,
  options: GlobalOptions,
  found: Extract<RunLookup, { ok: true }>,
  report: Report,
  onWarning: (text: string) => void = (text) => io.err(text),
): Promise<ReportExtras> {
  const sources = { ...(await loadExtrasSources(io, options)), place: placeOf(found), onWarning };
  return buildReportExtras(found.dir, report, sources);
}

/** The specs and perf settings of the project at `--cwd` and `--config`; `{}` with no config or one that cannot be loaded. Never throws, prints nothing. */
export async function loadExtrasSources(io: Io, options: GlobalOptions): Promise<ExtrasSources> {
  try {
    const { config } = await loadProjectConfig(io, options);
    if (config === null) return {};
    const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    return { specs: loaded.specs, perf: config.perf };
  } catch {
    return {};
  }
}
