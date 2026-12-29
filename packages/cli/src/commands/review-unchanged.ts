/**
 * Which pages of a pack an earlier review of the same site read just as they are now: the same bytes in every picture and in
 * the page text. A pack leaves them out with `--skip-unchanged`; what was reported on them stays in the report as known.
 */
import { eachReviewFinding, type Report } from '@smokejumper/core';
import type { RunPlace } from './report-previous';
import type { ReviewLevel } from './review-cost';
import { inPackRoutes } from './review-journeys';
import { earlierReviews, samePage } from './review-known';
import type { ReviewPack } from './review-pack';
import { readRunBytes } from './run-files';

type Route = ReviewPack['routes'][number];

/** Every file of the run that a reader of `route` is told to open, the small ones first. */
function filesOf(report: Report, route: Route): string[] {
  const shown = [route, ...(route.variants ?? [])];
  const urls = shown.map(({ url }) => url);
  const pages = report.pages.filter((p) => p.kind === 'page' && p.route === route.route && urls.includes(p.url));
  const long = pages.flatMap((p) => [...(p.screenshotParts ?? []), ...(p.screenshotFull === undefined ? [] : [p.screenshotFull])]);
  // the text of every size: a picture job names that of each picture it shows
  const texts = [...shown, ...pages].flatMap(({ snapshot }) => (snapshot === undefined ? [] : [snapshot]));
  return [...new Set([...texts, ...shown.flatMap(({ screenshots }) => Object.values(screenshots)), ...long, ...(route.journeys ?? []).map((j) => j.screenshot)])];
}

/** The files have the same names and bytes in both run folders. One that cannot be read is not the same: in doubt a page is read again. */
async function sameFiles(files: readonly string[], a: string, b: string): Promise<boolean> {
  try {
    for (const file of files) {
      const [now, then] = await Promise.all([readRunBytes(a, file), readRunBytes(b, file)]);
      if (!now.equals(then)) return false;
    }
    return files.length > 0;
  } catch {
    return false;
  }
}

type Review = NonNullable<Report['review']>;

const offerOf = (review: Review, route: Route) => review.coverage?.offered.find((offer) => offer.urls.some((url) => samePage(url, route.url)));

/**
 * The earlier review read the page at every width of the pack: that a pack offered it says nothing. A route with several
 * addresses never counts: a finding need not say which of them it means, so not all that is known of it could be carried on.
 */
function wasRead(review: Review, route: Route, widths: readonly number[]): boolean {
  const { coverage } = review;
  const offer = offerOf(review, route);
  const isOneAddress = (route.variants ?? []).length === 0 && offer?.urls.length === 1;
  return isOneAddress && coverage?.read?.includes(offer.route) === true && widths.every((width) => coverage.widths.includes(width));
}

/**
 * The page held every instruction that the owner has for it now: the earlier review was asked the same, word for word, and
 * none was broken here or left open. A page with a known finding that is still open counts as broken too: the one that named the
 * instruction may be left out as its repeat. Else the pages that are read would make it "holds" in the report of this run.
 */
function heldAll(review: Review, pack: ReviewPack, { route }: Route): boolean {
  const ofPage = <T extends { route?: string | undefined }>(all: readonly T[] | undefined): T[] => (all ?? []).filter((one) => one.route === undefined || one.route === route);
  const texts = (all: ReadonlyArray<{ text: string }>): string => JSON.stringify(all.map((one) => one.text).sort());
  const before = ofPage(review.instructions);
  const broken = eachReviewFinding(review.findings).filter((f) => f.instruction !== undefined);
  const isOpen = (review.known ?? []).some((k) => k.gone !== true && k.route === route);
  const held = ({ id, result }: (typeof before)[number]): boolean => {
    const naming = broken.filter((f) => f.instruction === id);
    return result === 'holds' || (result === 'broken' && !isOpen && naming.length > 0 && !naming.some((f) => f.route === route || f.alsoOn?.includes(route) === true));
  };
  return texts(before) === texts(ofPage(pack.instructions)) && before.every(held);
}

/**
 * The routes of `pack` that did not change since the newest earlier review that was given them, each with that run. A review of
 * the economy level counts for an economy pack only: what a small model did not see is no reason for a better one to look away.
 * It is passed over when it saw the same bytes; one that saw others ends the search, or what is known of the page would be of another state.
 */
export async function unchangedRoutes(report: Report, pack: ReviewPack, place: RunPlace, level: ReviewLevel): Promise<Map<string, string>> {
  const unchanged = new Map<string, string>();
  let pending = pack.routes;
  for await (const { ref, dir, review } of earlierReviews(report, place)) {
    if (pending.length === 0) break;
    const left: Route[] = [];
    for (const route of pending) {
      if (offerOf(review, route) === undefined) {
        left.push(route);
        continue;
      }
      if (!(await sameFiles(filesOf(report, route), pack.runDir, dir))) continue;
      if (review.level === 'economy' && level !== 'economy') left.push(route);
      else if (wasRead(review, route, pack.widths) && heldAll(review, pack, route)) unchanged.set(route.route, ref);
    }
    pending = left;
  }
  return unchanged;
}

const isOne = (n: number): boolean => n === 1;

/** The offer on the terminal, for a pack that holds every page; `unread` are the pages behind the cut of `--max-pages` that no earlier review read so. */
export const unchangedOffer = (routes: readonly string[], all: number, unread = 0): string => {
  const same = isOne(all) ? 'the one page of this pack is as an earlier review read it' : `all ${all} pages of this pack are as an earlier review read them`;
  if (routes.length === all && unread > 0) return `${same}, and ${unread} more ${isOne(unread) ? 'page' : 'pages'}, left out by --max-pages, ${isOne(unread) ? 'was' : 'were'} not read yet; --skip-unchanged packs such pages in their place`;
  if (routes.length === all) return `${same}: there is nothing new to read`;
  return `${routes.length} of these pages ${isOne(routes.length) ? 'is' : 'are'} as an earlier review read ${isOne(routes.length) ? 'it' : 'them'}: ${routes.join(', ')}; --skip-unchanged leaves ${isOne(routes.length) ? 'it' : 'them'} out and keeps what was reported on ${isOne(routes.length) ? 'it' : 'them'}`;
};

/** What `--skip-unchanged` did. */
export const unchangedNote = (routes: readonly string[]): string =>
  `left out ${routes.length} ${isOne(routes.length) ? 'page that is as an earlier review read it' : 'pages that are as an earlier review read them'}: ${routes.join(', ')}`;

/**
 * `pack` without the unchanged routes, which it names with the run that read them. Made before the known findings are placed:
 * what is known of a page left out stays with it in `unchangedRoutes`, for the report.
 */
export function withoutUnchanged(pack: ReviewPack, unchanged: ReadonlyMap<string, string>): ReviewPack {
  const isKept = (route: string): boolean => !unchanged.has(route);
  const shared = (pack.sharedCodeFindings ?? []).map((line) => ({ ...line, routes: line.routes.filter(isKept) })).filter((line) => line.routes.length > 0);
  const instructions = (pack.instructions ?? []).filter((one) => one.route === undefined || isKept(one.route));
  const { sharedCodeFindings: _all, instructions: _every, ...rest } = pack;
  return {
    ...rest,
    routes: inPackRoutes(pack.routes.filter((r) => isKept(r.route))),
    ...(shared.length === 0 ? {} : { sharedCodeFindings: shared }),
    ...(instructions.length === 0 ? {} : { instructions }),
    unchangedRoutes: inPackRoutes(pack.routes.filter((r) => !isKept(r.route))).map(({ route, url, journeys }) => ({ route, url, run: unchanged.get(route) as string, ...(journeys === undefined ? {} : { journeys }) })),
    refreshable: pack.refreshable.filter((offer) => isKept(offer.route)),
  };
}
