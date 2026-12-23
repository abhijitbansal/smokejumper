import type { Report } from '@smokejumper/core';
import { siteKey } from '../provenance/shown';
import type { RunPlace } from './report-previous';
import { readReport } from './run-files';
import { scanRuns } from './run-ref';
import { siteValue } from './review-paths';

// What the review of an earlier run already reported on the pages of a pack (spec runs): listed as known, so that the same
// pages reviewed again do not fill the report with the same findings.

/** How many earlier run folders are read, the newest first. */
const MAX_RUNS_READ = 20;
const MAX_TITLES_PER_ROUTE = 20;

export interface KnownFindings {
  /** the run whose review reported them, as `smokejumper report` takes it */
  run: string;
  findings: Array<{ category: string; title: string }>;
  /** how many more that review reported on the page */
  more?: number;
}

/** What tells two pages of a site apart: the path, and the hash of a page that is routed by it (`#/`, `#!/`). */
function pageKey(address: string): string {
  try {
    const url = new URL(address);
    return `${url.pathname.replace(/\/+$/, '')}${/^#!?\//.test(url.hash) ? url.hash : ''}`;
  } catch {
    return address;
  }
}

const isSignedIn = ({ run }: Report): boolean => run.signedIn === true || run.httpAccess === true || run.crawlAuth !== undefined;

/** The findings of a review on one page it was given; `undefined` when the page was not offered to it. */
function reportedOn(review: NonNullable<Report['review']>, address: string): KnownFindings['findings'] | undefined {
  const key = pageKey(address);
  const offered = review.coverage?.offered.find((o) => o.urls.some((url) => pageKey(url) === key));
  if (offered === undefined) return undefined;
  // a finding that names no URL is of this page only when the review saw one page of the route: in doubt it is left to be said again
  return review.findings
    .filter((f) => f.route === offered.route && (f.url === undefined ? offered.urls.length === 1 : pageKey(f.url) === key))
    .map((f) => ({ category: f.category, title: f.title }));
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
 * page said is not sent on with a pack that holds none. A report that cannot be read is passed over.
 */
export async function knownFromEarlier(report: Report, routes: ReadonlyArray<{ route: string; url: string }>, place: RunPlace): Promise<Map<string, KnownFindings>> {
  const known = new Map<string, KnownFindings>();
  if (report.run.mode !== 'run') return known;
  let pending = [...routes];
  for (const run of await earlierRuns(place)) {
    if (pending.length === 0) break;
    const stored = await readReport(run.dir);
    if ('error' in stored || siteKey(stored.report.run.baseURL) !== siteKey(report.run.baseURL)) continue;
    const { review } = stored.report;
    if (review === undefined || review.kind === 'judge-only' || (isSignedIn(stored.report) && !isSignedIn(report))) continue;
    pending = pending.filter(({ route, url }) => {
      const findings = reportedOn(review, url);
      if (findings === undefined) return true;
      const more = findings.length - MAX_TITLES_PER_ROUTE;
      if (findings.length > 0) known.set(route, { run: run.ref, findings: findings.slice(0, MAX_TITLES_PER_ROUTE), ...(more > 0 ? { more } : {}) });
      return false;
    });
  }
  return known;
}

/** The lines of `pack.md` and of a picture job for what is known of one page. */
export function knownLines(known: KnownFindings | undefined): string[] {
  if (known === undefined) return [];
  return [
    `- Already reported by the review of an earlier run, ${siteValue(known.run)} (do not report these again; they are in that run's report):`,
    ...known.findings.map((f) => `  - ${f.category}: ${siteValue(f.title)}`),
    ...(known.more === undefined ? [] : [`  - and ${known.more} more`]),
  ];
}
