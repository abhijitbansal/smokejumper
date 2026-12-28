// A site that refuses the crawler (D451). A crawl admits a page only when the link probe answered under 400, so a 403 or 429
// document that the browser then gets, with no sign-in and no `http` access, is the site's answer to an automated visit and
// not the page. Nothing is retried, and nothing is sent under another identity.
import { documentUrl, placeOf } from './hash-page';
import { hasHttpAccess } from './http-access';
import { languageOf } from './page-variants';
import type { PagePassInput } from './page-pass';
import { addressHasUserInfo } from './page-pass-state';
import type { RunOutcome } from './types';

const REFUSAL_STATUSES: ReadonlySet<number> = new Set([403, 429]);

/** After this many refused page loads a crawl loads no further page and probes no further link. */
export const REFUSAL_LIMIT = 3;

/** How the run's warning about refusals begins: the CLI finds the reason of an incomplete run by it. */
export const REFUSAL_PREFIX = 'the site refused ';

type Visit = Pick<PagePassInput, 'crawl' | 'storageState' | 'http' | 'baseURL'> & { url?: string };

/** Whether a page pass is a crawl's visit with no access at all. A password in its address or in the run's is access, as `http` is (D455). */
export function isAnonymousCrawl(input: Visit): boolean {
  const open = input.storageState === undefined && !hasHttpAccess(input.http) && !addressHasUserInfo(input.url) && !addressHasUserInfo(input.baseURL);
  return input.crawl === true && open;
}

/** Whether the document of a page pass is a refusal. A 405 is one only on further evidence (`turned-away.ts`). */
export function isRefusal(input: Visit, status: number | null): boolean {
  return isAnonymousCrawl(input) && status !== null && REFUSAL_STATUSES.has(status);
}

/** What a run knows of the refusals it got. */
export interface Refusals {
  /** page passes that loaded a document, refused or not */
  checks: number;
  refused: number;
  statuses: Set<number>;
  /** the pages that were found and not loaded because the run had stopped, as `placeOf` compares them; only counted */
  notLoaded: Set<string>;
  /** the sets of language variants those pages belong to, so that counting one more costs no pass over all of them */
  notLoadedGroups: Set<string>;
}

export const newRefusals = (): Refusals => ({ checks: 0, refused: 0, statuses: new Set(), notLoaded: new Set(), notLoadedGroups: new Set() });

/** A site that stopped the run can still list links without end; past this many the count stays where it is, a floor. */
const MAX_NOT_LOADED = 1000;

/** Counts one page or link that the stopped run did not load. */
export function noteNotLoaded(refusals: Refusals, address: string): void {
  if (refusals.notLoaded.size >= MAX_NOT_LOADED) return;
  refusals.notLoaded.add(placeOf(address));
  const group = languageOf(address)?.group;
  if (group !== undefined) refusals.notLoadedGroups.add(group);
}

/** Counts one page pass: `refusedWith` is the status of a refused document, undefined for any other. */
export function noteCheck(refusals: Refusals, refusedWith: number | null | undefined): void {
  refusals.checks++;
  if (typeof refusedWith !== 'number') return;
  refusals.refused++;
  refusals.statuses.add(refusedWith);
}

export const stoppedByRefusals = (refusals: Refusals): boolean => refusals.refused >= REFUSAL_LIMIT;

/** The one warning of a run that was refused. */
export function refusalSentence({ checks, refused, statuses, notLoaded }: Refusals): string {
  const said = `${REFUSAL_PREFIX}${refused} of ${checks} page checks (${[...statuses].sort().join(', ')}), which looks like protection against automated visits; those pages were not checked`;
  if (notLoaded.size === 0) return said;
  // links, not pages: nothing was asked, so one of them can lead to a file, to nothing, or to a page seen already
  const links = notLoaded.size === 1 ? '1 more link was' : `${notLoaded.size} more links were`;
  return `${said}; after ${REFUSAL_LIMIT} refusals the crawl loaded no further page and probed no further link, so at least ${links} not checked`;
}

type Raw = RunOutcome['findings'][number];

/**
 * A link that answered 403 or 429 to the probe says more about the site's protection than about the link when the site
 * stopped the run, or refused that link's own page: it no longer gates, and says why. One refused page says nothing of
 * the others. Asked once, of every finding of the run, so no order of passes changes it.
 */
export function lowerRefusedLinks(findings: readonly Raw[], refusals: Refusals, refusedPages: readonly string[]): Raw[] {
  const refused = new Set(refusedPages.map(documentUrl));
  const stopped = stoppedByRefusals(refusals);
  return findings.map((finding) => {
    const { status, url } = finding.details ?? {};
    if (finding.checkId !== 'broken-links' || !finding.gating || typeof status !== 'number' || !REFUSAL_STATUSES.has(status)) return finding;
    if (!stopped && !(typeof url === 'string' && refused.has(documentUrl(url)))) return finding;
    return { ...finding, gating: false, message: `${finding.message}. Not gating: the site refused this automated crawl, so the link may open for a visitor` };
  });
}
