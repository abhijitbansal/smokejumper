import { storedReviewKnownSchema, type Report, type StoredReviewKnown } from '@smokejumper/core';
import { siteKey } from '../provenance/shown';
import type { RunPlace } from './report-previous';
import { readReport } from './run-files';
import { scanRuns } from './run-ref';
import { siteValue } from './review-paths';

// What the review of an earlier run already reported on the pages of a pack (spec runs): listed as known, so that the same
// pages reviewed again do not fill the report with the same findings.

/** How many earlier run folders are read, the newest first. */
const MAX_RUNS_READ = 20;
/** How many of one page `pack.md` and a picture job print: `pack.json` holds them all, so that all reach the new report. */
const MAX_TITLES_PRINTED = 20;
/** The most known findings one pack holds, over all its routes. */
export const MAX_KNOWN_ENTRIES = 2000;

type Known = Pick<StoredReviewKnown, 'category' | 'severity' | 'title' | 'run'>;

export interface KnownFindings {
  /** each with the run whose review wrote it, as `smokejumper report` takes it */
  findings: Known[];
  /** how many more were reported on the page and are not in the pack, which was full */
  more?: number;
}

/**
 * What tells two pages of a site apart: the path, the query (`/item?id=1` is not `/item?id=2`: a fault of one, listed as
 * known for the other, would be left out there), and the hash of a page that is routed by it (`#/`, `#!/`).
 */
function pageKey(address: string): string {
  try {
    const url = new URL(address);
    return `${url.pathname.replace(/\/+$/, '')}${url.search}${/^#!?\//.test(url.hash) ? url.hash : ''}`;
  } catch {
    return address;
  }
}

const isSignedIn = ({ run }: Report): boolean => run.signedIn === true || run.httpAccess === true || run.crawlAuth !== undefined;

/**
 * What the review of the run `ref` leaves standing on one page it was given: its own findings, and what it carried from an
 * earlier run and did not say is gone, each under the run that wrote it. `undefined` when the page was not offered to it.
 */
function reportedOn(review: NonNullable<Report['review']>, address: string, ref: string): Known[] | undefined {
  const key = pageKey(address);
  const offered = review.coverage?.offered.find((o) => o.urls.some((url) => pageKey(url) === key));
  if (offered === undefined) return undefined;
  // a finding that names no URL is of this page only when the review saw one page of the route: in doubt it is left to be said again
  const own = review.findings
    .filter((f) => f.route === offered.route && (f.url === undefined ? offered.urls.length === 1 : pageKey(f.url) === key))
    .map((f) => ({ category: f.category, severity: f.severity, title: f.title, run: ref }));
  const carried = (review.known ?? []).filter((k) => k.gone !== true && pageKey(k.url) === key).map(({ category, severity, title, run }) => ({ category, severity, title, run }));
  return [...own, ...carried];
}

/** The earlier runs of the runs directory, newest first; none for a run folder that is not one of them. */
async function earlierRuns(place: RunPlace) {
  const { id, name } = place;
  if (id === null) return [];
  const runs = await scanRuns(place.runsDir, 'report.json');
  if (!runs.some((r) => r.id === id && r.name === name)) return [];
  return runs.filter((r) => r.id < id).slice(0, MAX_RUNS_READ);
}

/**
 * For each route of a pack of a spec run, what the newest earlier review of its page reported there, when that was anything.
 * Only reviews of the same site count, and a review of a signed-in run only for a run that signed in too: what a signed-in
 * page said is not sent on with a pack that holds none. A report that cannot be read is passed over. A pack holds
 * `MAX_KNOWN_ENTRIES`; `leftOut` counts those past it.
 */
export async function knownFromEarlier(report: Report, routes: ReadonlyArray<{ route: string; url: string }>, place: RunPlace): Promise<{ byRoute: Map<string, KnownFindings>; leftOut: number }> {
  const byRoute = new Map<string, KnownFindings>();
  let leftOut = 0;
  if (report.run.mode !== 'run') return { byRoute, leftOut };
  let room = MAX_KNOWN_ENTRIES;
  let pending = [...routes];
  for (const run of await earlierRuns(place)) {
    if (pending.length === 0) break;
    const stored = await readReport(run.dir);
    if ('error' in stored || siteKey(stored.report.run.baseURL) !== siteKey(report.run.baseURL)) continue;
    const { review } = stored.report;
    if (review === undefined || review.kind === 'judge-only' || (isSignedIn(stored.report) && !isSignedIn(report))) continue;
    pending = pending.filter(({ route, url }) => {
      const findings = reportedOn(review, url, run.ref);
      if (findings === undefined) return true;
      const kept = findings.slice(0, room);
      const more = findings.length - kept.length;
      room -= kept.length;
      leftOut += more;
      if (kept.length > 0) byRoute.set(route, { findings: kept, ...(more > 0 ? { more } : {}) });
      return false;
    });
  }
  return { byRoute, leftOut };
}

/** The lines of `pack.md` and of a picture job for what is known of one page, under the run that reported it. */
export function knownLines(known: KnownFindings | undefined): string[] {
  if (known === undefined) return [];
  const printed = known.findings.slice(0, MAX_TITLES_PRINTED);
  const rest = known.findings.length - printed.length + (known.more ?? 0);
  const runs = [...new Set(printed.map((f) => f.run))];
  return [
    ...runs.flatMap((run) => [
      `- Already reported by the review of an earlier run, ${siteValue(run)} (do not report these again; the report of this run lists them as not checked again):`,
      ...printed.filter((f) => f.run === run).map((f) => `  - ${f.category}: ${siteValue(f.title)}`),
    ]),
    ...(rest === 0 ? [] : [`  - and ${rest} more`]),
  ];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** An entry as a pack writes it: the stored shape, with the limits of the text it was taken from. */
const packedKnownSchema = storedReviewKnownSchema.omit({ gone: true }).refine((k) => k.title.length <= 120 && k.run.length <= 200 && k.route.length <= 500 && k.url.length <= 2000);

/**
 * What `routes` of a `pack.json` listed as known, as `review.known` stores it. The run folder is input: an entry that is not
 * in the shape a pack writes is left out. `run` is only ever shown as text.
 */
export function knownOfPack(routes: unknown): StoredReviewKnown[] {
  const entries = (Array.isArray(routes) ? routes : []).flatMap((item: unknown) => {
    if (!isRecord(item) || !isRecord(item.known) || !Array.isArray(item.known.findings)) return [];
    const { route, url } = item;
    return item.known.findings.slice(0, MAX_KNOWN_ENTRIES).flatMap((finding: unknown) => {
      const read = packedKnownSchema.safeParse(isRecord(finding) ? { ...finding, route, url } : undefined);
      return read.success ? [read.data] : [];
    });
  });
  return entries.slice(0, MAX_KNOWN_ENTRIES);
}

const titleKey = (route: string, title: string): string => JSON.stringify([route, title.trim().toLowerCase().replace(/\s+/g, ' ')]);

/** A route or a title as an answer gives it back: as it is, or as the pack printed it, with or without the code quotes. */
const names = (given: string, stored: string): boolean => {
  const printed = siteValue(stored);
  return given === stored || given === printed || given === printed.slice(1, -1);
};

type Gone = ReadonlyArray<{ route: string; title: string }>;

const isGoneEntry = (known: StoredReviewKnown, entry: Gone[number]): boolean => names(entry.route, known.route) && names(entry.title, known.title);

/** One error for each `gone` entry of an answer that names no finding the pack lists as known. */
export function unknownGone(gone: Gone | undefined, known: readonly StoredReviewKnown[]): string[] {
  return (gone ?? []).flatMap((entry, i) => (known.some((k) => isGoneEntry(k, entry)) ? [] : [`gone[${i}]: the pack lists no known finding "${entry.title}" on ${entry.route}`]));
}

/** `known` with those the answer calls gone marked so: they are not "not checked", the reviewer says what became of them. */
export function markGone(known: readonly StoredReviewKnown[], gone: Gone | undefined): StoredReviewKnown[] {
  return known.map((k) => ((gone ?? []).some((entry) => isGoneEntry(k, entry)) ? { ...k, gone: true } : k));
}

/** The known entries that the findings of an answer do not say again: one that is reported anew is not also "not checked". */
export function notReportedAgain(known: readonly StoredReviewKnown[], findings: ReadonlyArray<{ route: string; title: string }>): StoredReviewKnown[] {
  const said = new Set(findings.map((f) => titleKey(f.route, f.title)));
  return known.filter((k) => !said.has(titleKey(k.route, k.title)));
}
