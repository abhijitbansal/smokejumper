import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { addressKey, eachReviewFinding, REDACTED, storedReviewKnownSchema, type Report, type StoredReviewKnown } from '@smokejumper/core';
import { siteKey } from '../provenance/shown';
import type { RunPlace } from './report-previous';
import type { ReviewLevel } from './review-cost';
import { readReport } from './run-files';
import { namesOneFault } from './review-join';
import { wasSignedIn } from '../screens-note';
import { scanRuns } from './run-ref';
import { siteValue } from './review-paths';

// What the review of an earlier run already reported on the pages of a pack: listed as known, so that the same
// pages reviewed again do not fill the report with the same findings.

/** How many earlier reviews of the site are read, the newest first, and how many of the newest runs are opened to look for one. */
const MAX_REVIEWS_READ = 20;
/** How many of one page `pack.md` and a picture job print: `pack.json` holds them all, so that all reach the new report. */
const MAX_TITLES_PRINTED = 40;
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
 * Whether two addresses open one page (`addressKey`: a fault of `/item?id=1`, listed as known for `/item?id=2`, would be
 * left out there). Two pages can become one address once a part of it is masked, so a masked address is no page's.
 */
export const samePage = (a: string, b: string): boolean => !a.includes(REDACTED) && !b.includes(REDACTED) && addressKey(a) === addressKey(b);

/** 0 for a run with no sign-in, 2 for one that signed in, and 1 for one of which that is not known. */
const signInRank = (report: Report): number => ({ false: 0, unknown: 1, true: 2 })[String(wasSignedIn(report)) as 'false' | 'unknown' | 'true'];

/**
 * What the review of the run `ref` leaves standing on one page it was given: its own findings, and what it carried from an
 * earlier run and did not say is gone, each under the run that wrote it. `undefined` when the page was not offered to it
 * and it carried nothing for it.
 */
function reportedOn(review: NonNullable<Report['review']>, address: string, ref: string): Known[] | undefined {
  const isIt = (url: string): boolean => samePage(address, url);
  const held = (review.known ?? []).filter((k) => isIt(k.url));
  const carried = held.filter((k) => k.gone !== true).map(({ category, severity, title, run }) => ({ category, severity, title, run }));
  const offered = review.coverage?.offered.find((o) => o.urls.some(isIt));
  const asKnown = (f: (typeof review.findings)[number]): Known => ({ category: f.category, severity: f.severity, title: f.title, run: ref });
  // a page the review saw only in a picture of a journey is not among those offered: what it carried of it, called gone or filed anew stands
  if (offered === undefined) {
    const anew = eachReviewFinding(review.findings).filter((f) => held.some((k) => k.route === f.route) && (f.url === undefined || isIt(f.url)));
    return held.length > 0 ? [...anew.map(asKnown), ...carried] : undefined;
  }
  // a finding that names no URL is of this page only when the review saw one page of the route: in doubt it is left to be said again
  // a route of `alsoOn` has no URL of its own, so it counts only when the review saw one page of it
  const single = offered.urls.length === 1;
  const onIt = (f: (typeof review.findings)[number]): boolean => (f.route === offered.route && (f.url === undefined ? single : isIt(f.url))) || (single && f.alsoOn?.includes(offered.route) === true);
  const own = eachReviewFinding(review.findings).filter(onIt).map(asKnown);
  return [...own, ...carried];
}

/** The addresses of `report` that were sent on to `address`: what was said of one was seen on the page that `address` opens. */
export function sentOnTo(report: Report, address: string): string[] {
  const from = report.pages.flatMap(({ kind, url, redirect }) => (kind === 'page' && redirect !== undefined && URL.canParse(redirect.to, url) && samePage(new URL(redirect.to, url).href, address) ? [url] : []));
  return [...new Set(from)];
}

/** What the review of `report` says of the page at `address`, else of the first page that was sent on to it. */
function saidOf(report: Report, review: NonNullable<Report['review']>, address: string, ref: string): Known[] | undefined {
  for (const at of [address, ...sentOnTo(report, address)]) {
    const said = reportedOn(review, at, ref);
    if (said !== undefined) return said;
  }
  return undefined;
}

/** The earlier runs of the runs directory, newest first; none for a run folder that is not one of them. */
async function earlierRuns(place: RunPlace) {
  const { id, name } = place;
  if (id === null) return [];
  const runs = await scanRuns(place.runsDir, 'report.json');
  if (!runs.some((r) => r.id === id && r.name === name)) return [];
  const earlier = runs.filter((r) => r.id < id);
  // a project that crawls more often than it reviews: past the newest runs only a folder that a pack was written in is opened
  const hasPack = (dir: string): Promise<boolean> => lstat(join(dir, 'review')).then((info) => info.isDirectory(), () => false);
  const opened = await Promise.all(earlier.map(async (run, i) => i < MAX_REVIEWS_READ || (await hasPack(run.dir))));
  return earlier.filter((_run, i) => opened[i]);
}

/**
 * The reviews of earlier runs that may speak of the pages of `report`, newest first, each read when it is asked for. Only
 * reviews of the same site count, and a review of a signed-in run only for a run that signed in too: what a signed-in page said
 * is not sent on with a pack that holds none. A run of which that is not known may have signed in, so it counts for no public one. A report that cannot be read is passed over.
 */
export async function* earlierReviews(report: Report, place: RunPlace): AsyncGenerator<{ ref: string; dir: string; report: Report; review: NonNullable<Report['review']> }> {
  let left = MAX_REVIEWS_READ;
  for (const { ref, dir } of await earlierRuns(place)) {
    if (left === 0) return;
    const stored = await readReport(dir);
    if ('error' in stored || siteKey(stored.report.run.baseURL) !== siteKey(report.run.baseURL)) continue;
    const { review } = stored.report;
    if (review === undefined || review.kind === 'judge-only' || signInRank(stored.report) > signInRank(report)) continue;
    left -= 1;
    yield { ref, dir, report: stored.report, review };
  }
}

/**
 * For each route of a pack, what the newest earlier review of its page reported there, when that was anything. A pack holds
 * `MAX_KNOWN_ENTRIES`; `leftOut` counts those past it. For the thorough level an economy
 * review does not end the search: what the newest thorough one left standing is known beside it, also when the small model
 * called it gone or lost it since.
 */
export async function knownFromEarlier(report: Report, routes: ReadonlyArray<{ route: string; url: string }>, place: RunPlace, level: ReviewLevel = 'thorough'): Promise<{ byRoute: Map<string, KnownFindings>; leftOut: number }> {
  const byRoute = new Map<string, KnownFindings>();
  let leftOut = 0;
  let room = MAX_KNOWN_ENTRIES;
  let pending = [...routes];
  // what the newest economy review said of a page, while the thorough one before it is looked for
  const small = new Map<string, Known[]>();
  const hold = (route: string, findings: readonly Known[]): void => {
    const kept = findings.slice(0, room);
    const more = findings.length - kept.length;
    room -= kept.length;
    leftOut += more;
    if (kept.length > 0) byRoute.set(route, { findings: kept, ...(more > 0 ? { more } : {}) });
  };
  for await (const { ref, report: earlier, review } of earlierReviews(report, place)) {
    if (pending.length === 0) break;
    pending = pending.filter(({ route, url }) => {
      const findings = saidOf(earlier, review, url, ref);
      if (findings === undefined) return true;
      if (review.level === 'economy' && level !== 'economy') {
        if (!small.has(route)) small.set(route, findings);
        return true;
      }
      const newer = small.get(route) ?? [];
      small.delete(route);
      hold(route, [...newer, ...findings.filter((f) => !newer.some((n) => problemKey({ ...n, route }) === problemKey({ ...f, route })))]);
      return false;
    });
  }
  for (const [route, findings] of small) hold(route, findings);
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

/** An entry as a pack writes it: the stored shape, without what only an answer may say. */
const packedKnownSchema = storedReviewKnownSchema.omit({ gone: true });

/** The limits of the text an entry was taken from. */
const fits = (k: StoredReviewKnown): boolean => k.title.length <= 120 && k.run.length <= 200 && k.route.length <= 500 && k.url.length <= 2000;

/** What of a route of a `pack.json` can list known findings: the route itself, and the page each of its journeys ended on. */
function placesOf(item: unknown): unknown[] {
  if (!isRecord(item)) return [];
  const journeys: unknown[] = Array.isArray(item.journeys) ? item.journeys : [];
  return [item, ...journeys.map((journey) => (isRecord(journey) ? journey.page : undefined))];
}

/**
 * What `routes` of a `pack.json` listed as known, as `review.known` stores it. The run folder is input: an entry that is not
 * in the shape a pack writes is left out. `run` is only ever shown as text. `tooLong` counts those of the right shape that
 * are left out for their length: `pack.md` said the report would list them, so the ingest warns.
 */
export function knownOfPack(routes: unknown): { known: StoredReviewKnown[]; tooLong: number } {
  const read = (Array.isArray(routes) ? routes : []).flatMap(placesOf).flatMap((place: unknown) => {
    if (!isRecord(place) || !isRecord(place.known) || !Array.isArray(place.known.findings)) return [];
    const { route, url } = place;
    return place.known.findings.slice(0, MAX_KNOWN_ENTRIES).flatMap((finding: unknown) => {
      const entry = packedKnownSchema.safeParse(isRecord(finding) ? { ...finding, route, url } : undefined);
      return entry.success ? [entry.data] : [];
    });
  });
  // a page that `--skip-unchanged` left out can also be the end of a journey of one that stayed
  const byFault = new Map<string, StoredReviewKnown>();
  for (const k of read) {
    const key = `${problemKey(k)} ${addressKey(k.url)}`;
    const held = byFault.get(key);
    // listed twice with two severities, it keeps the higher one
    if (held === undefined || SEVERITY_RANK[k.severity] > SEVERITY_RANK[held.severity]) byFault.set(key, k);
  }
  const once = [...byFault.values()];
  const fitting = once.filter(fits);
  return { known: fitting.slice(0, MAX_KNOWN_ENTRIES), tooLong: once.length - fitting.length };
}

const titleKey = (route: string, title: string): string => JSON.stringify([route, title.trim().toLowerCase().replace(/\s+/g, ' ')]);

/** A route or a title as an answer gives it back: as it is, or as the pack printed it, with or without the code quotes. */
const names = (given: string, stored: string): boolean => {
  const printed = siteValue(stored);
  return given === stored || given === printed || given === printed.slice(1, -1);
};

type Gone = ReadonlyArray<{ route: string; title: string }>;

const isGoneEntry = (known: StoredReviewKnown, entry: Gone[number]): boolean => names(entry.route, known.route) && names(entry.title, known.title);

/** The known finding an answer means by its route and title. */
export const knownNamed = (entry: Gone[number], known: readonly StoredReviewKnown[]): StoredReviewKnown | undefined => known.find((k) => isGoneEntry(k, entry));

/** How many known findings an error names, those of the page in question first. */
const MAX_KNOWN_NAMED = 5;

/** Why `entry` names no known finding, with what the pack does list; `or` is what to do when it is none of them. */
export function unknownKnown(entry: Gone[number], known: readonly StoredReviewKnown[], or: string): string {
  const what = `the pack lists no known finding "${entry.title}" on ${entry.route}`;
  if (known.length === 0) return `${what}; it lists none at all: ${or}`;
  const near = [...known.filter((k) => names(entry.route, k.route)), ...known.filter((k) => !names(entry.route, k.route))];
  const more = near.length - MAX_KNOWN_NAMED;
  const listed = near.slice(0, MAX_KNOWN_NAMED).map((k) => `"${k.title}" on ${k.route}`).join(', ');
  return `${what}; write the route and the title as the pack prints them (it lists ${listed}${more > 0 ? `, and ${more} more` : ''}), or ${or}`;
}

/** One error for each `gone` entry of an answer that names no finding the pack lists as known. */
export function unknownGone(gone: Gone | undefined, known: readonly StoredReviewKnown[]): string[] {
  return (gone ?? []).flatMap((entry, i) => (knownNamed(entry, known) !== undefined ? [] : [`gone[${i}]: ${unknownKnown(entry, known, 'leave the entry out')}`]));
}

/** `known` with those the answer calls gone marked so: they are not "not checked", the reviewer says what became of them. */
export function markGone(known: readonly StoredReviewKnown[], gone: Gone | undefined): StoredReviewKnown[] {
  return known.map((k) => ((gone ?? []).some((entry) => isGoneEntry(k, entry)) ? { ...k, gone: true } : k));
}

type Said = Pick<StoredReviewKnown, 'route' | 'title' | 'category'> & { alsoOn?: readonly string[] | undefined };

/** One problem said twice on one page: the same route, title and category. */
const problemKey = (of: Said, route = of.route): string => `${of.category} ${titleKey(route, of.title)}`;
const problemKeys = (of: Said): string[] => [of.route, ...(of.alsoOn ?? [])].map((route) => problemKey(of, route));

/** The finding says the entry again, on a page it names: the same title on another page is no more than a likeness. */
export const saysAgain = (finding: Said, entry: StoredReviewKnown): boolean => problemKeys(finding).includes(problemKey(entry));

/**
 * For each finding that says no entry again: the first entry of another page with its title, when that says enough to be
 * the same fault there (the header of every page). It is only named: not counted, and its severity is not taken.
 */
export function namedElsewhere<T extends Said>(findings: readonly T[], known: readonly StoredReviewKnown[]): Array<{ finding: T; entry: StoredReviewKnown }> {
  return findings.flatMap((finding) => {
    if (!namesOneFault(finding.title, finding.category) || known.some((k) => saysAgain(finding, k))) return [];
    const entry = known.find((k) => problemKey(finding, k.route) === problemKey(k));
    return entry === undefined ? [] : [{ finding, entry }];
  });
}

/** How many findings of an answer an earlier review reported too. */
export const alreadyKnown = (findings: readonly Said[], known: readonly StoredReviewKnown[]): number => findings.filter((f) => known.some((k) => saysAgain(f, k))).length;

/**
 * The known entries that the findings of an answer do not say again: one that is reported anew is not also "not checked".
 * An entry of a page that no finding names stays: that page was not looked at.
 */
export function notReportedAgain(known: readonly StoredReviewKnown[], findings: readonly Said[]): StoredReviewKnown[] {
  const said = new Set(findings.flatMap(problemKeys));
  return known.filter((k) => !said.has(problemKey(k)));
}

const SEVERITY_RANK = { low: 0, medium: 1, high: 2 } as const;

/**
 * The findings of an answer, each with the higher severity of itself and of the known entries it says again: those leave
 * the known list, and what they were rated must not leave with them. `raised` names each that changed.
 */
export function keptSeverity<T extends Said & Pick<StoredReviewKnown, 'severity'>>(findings: readonly T[], known: readonly StoredReviewKnown[]): { findings: T[]; raised: Array<{ finding: T; run: string }> } {
  const raised: Array<{ finding: T; run: string }> = [];
  const next = findings.map((f) => {
    const k = known.filter((entry) => saysAgain(f, entry)).reduce<StoredReviewKnown | undefined>((top, entry) => (top === undefined || SEVERITY_RANK[entry.severity] > SEVERITY_RANK[top.severity] ? entry : top), undefined);
    if (k === undefined || SEVERITY_RANK[k.severity] <= SEVERITY_RANK[f.severity]) return f;
    const finding = { ...f, severity: k.severity };
    raised.push({ finding, run: k.run });
    return finding;
  });
  return { findings: next, raised };
}
